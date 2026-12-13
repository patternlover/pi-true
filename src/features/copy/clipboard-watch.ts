/**
 * Regular-mode clipboard watcher (DESIGN.md, "Regular mode").
 *
 * In regular mode the terminal owns selection and copy, so there is no
 * selection for pi-true to intercept. It watches the system clipboard instead:
 * when a new text appears that is made of rows pi-true recorded while
 * rendering, the text is rewritten in place with the resolved one (wraps
 * joined, decoration stripped, table cells as TSV). A copy that is not fully
 * recognised is left untouched.
 *
 * One long-lived child process per platform where that is possible:
 *
 * | platform | backend                                              |
 * | -------- | ---------------------------------------------------- |
 * | darwin   | `osascript -l JavaScript` polling NSPasteboard        |
 * | linux    | `wl-paste --watch` (Wayland), else xclip/xsel polling |
 * | win32    | `powershell -NoProfile` polling `Get-Clipboard`       |
 *
 * `PI_TRUE_CLIPBOARD_FILE` replaces the platform backend with a file, which is
 * what the e2e uses: no GUI, no real clipboard, deterministic. Over SSH the
 * clipboard belongs to the connecting machine and there is nothing local to
 * watch, so no backend is chosen (unless the file backend is set).
 *
 * The watcher never throws into pi: a backend that cannot start yields a
 * reason (shown by `/true`), a crashed backend is restarted at most three
 * times and then switched off with one warning. A write goes through pi's own
 * `copyToClipboard`; the read-back of our own write is recognised and ignored.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { ProvenanceRecord } from "./record.ts";
import { resolveCopiedText, type WidthUtils } from "./text-resolve.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface ClipboardWatchOptions {
  record: ProvenanceRecord;
  utils: WidthUtils;
  /** pi's own clipboard write (host.copy). */
  write(text: string): Promise<void> | void;
  /** Injected in tests: platform, environment, tool lookup and process spawner. */
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  hasTool?: (name: string) => boolean;
  spawn?: SpawnFn;
  /** Poll interval of the polling backends (ms). */
  pollMs?: number;
  /** Quiet time before a clipboard change is resolved (ms). */
  debounceMs?: number;
  warn?(message: string): void;
  /** Called after each successful rewrite (tests and diagnostics). */
  onWrite?(text: string): void;
  /**
   * Whether pi's terminal has focus. A change made while another app is in
   * front is that app's copy, never a terminal selection of pi's rows, so it is
   * left alone (a word copied in a browser must not grow into a pi table cell).
   * Omitted = always active.
   */
  isActive?(): boolean;
}

export interface ClipboardWatch {
  /** Backend name for `/true`: "osascript", "file", ... */
  backend: string;
  stop(): void;
}

export type WatchOutcome = { ok: true; watch: ClipboardWatch } | { ok: false; reason: string };

/** A spawned child: stdout chunks go to the callback, `exited` settles however it ended. */
export interface ChildHandle {
  kill(): void;
  exited: Promise<void>;
}

export type SpawnFn = (
  command: string,
  args: string[],
  onStdout: (chunk: string) => void,
) => ChildHandle | undefined;

export type BackendChoice =
  | { kind: "file"; path: string }
  | { kind: "osascript" }
  | { kind: "wl-paste" }
  | { kind: "xclip" }
  | { kind: "xsel" }
  | { kind: "powershell" }
  | { kind: "unavailable"; reason: string };

const RESTART_LIMIT = 3;

/**
 * Pick a backend from the environment. Pure apart from the tool lookup, so
 * every platform's decision is unit-tested on one machine.
 */
export function chooseBackend(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  hasTool: (name: string) => boolean,
): BackendChoice {
  const file = env.PI_TRUE_CLIPBOARD_FILE;
  if (file !== undefined && file !== "") return { kind: "file", path: file };
  // A remote session's clipboard is the connecting machine's: pi's OSC 52 copy
  // reaches it, a process on this host cannot read it.
  if (env.SSH_CONNECTION !== undefined || env.SSH_TTY !== undefined) {
    return { kind: "unavailable", reason: "over SSH the clipboard is on the client" };
  }
  if (platform === "darwin") {
    return hasTool("osascript")
      ? { kind: "osascript" }
      : { kind: "unavailable", reason: "osascript not found" };
  }
  if (platform === "linux") {
    if (env.WAYLAND_DISPLAY !== undefined && hasTool("wl-paste")) return { kind: "wl-paste" };
    if (hasTool("xclip")) return { kind: "xclip" };
    if (hasTool("xsel")) return { kind: "xsel" };
    return { kind: "unavailable", reason: "no wl-paste, xclip or xsel" };
  }
  if (platform === "win32") {
    return hasTool("powershell")
      ? { kind: "powershell" }
      : { kind: "unavailable", reason: "powershell not found" };
  }
  return { kind: "unavailable", reason: `no clipboard backend for ${platform}` };
}

/** `which`, without spawning: a PATH lookup over the injected environment. */
export function toolFinder(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): (name: string) => boolean {
  const extensions =
    platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  const mode = platform === "win32" ? constants.F_OK : constants.X_OK;
  return (name: string): boolean => {
    for (const dir of (env.PATH ?? "").split(delimiter)) {
      if (dir === "") continue;
      for (const extension of extensions) {
        try {
          accessSync(join(dir, name + extension), mode);
          return true;
        } catch {
          // keep looking
        }
      }
    }
    return false;
  };
}

const defaultSpawn: SpawnFn = (command, args, onStdout) => {
  try {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => onStdout(chunk));
    child.on("error", () => {
      // the exit promise settles the restart logic; nothing to report here
    });
    return {
      kill: () => {
        try {
          child.kill();
        } catch {
          // already gone
        }
      },
      exited: new Promise<void>((resolve) => child.once("close", () => resolve())),
    };
  } catch {
    return undefined;
  }
};

/**
 * NSPasteboard change counter in JXA: one JSON line per new text, and nothing
 * else. It exits when pi does: a pi killed without its shutdown (kill -9, a
 * closed terminal) reparents the watcher to launchd (ppid 1), never an orphan
 * loop that outlives the session.
 */
export const OSASCRIPT_SOURCE = `
ObjC.import('AppKit');
ObjC.import('Foundation');
ObjC.bindFunction('getppid', ['int', []]);
const pasteboard = $.NSPasteboard.generalPasteboard;
let last = Number(pasteboard.changeCount);
while ($.getppid() !== 1) {
  const count = Number(pasteboard.changeCount);
  if (count !== last) {
    last = count;
    const value = pasteboard.stringForType('public.utf8-plain-text');
    if (value && !value.isNil()) {
      const text = ObjC.unwrap(value);
      if (typeof text === 'string') {
        const line = JSON.stringify({ text: text }) + '\\n';
        $.NSFileHandle.fileHandleWithStandardOutput.writeData(
          $.NSString.alloc.initWithUTF8String(line).dataUsingEncoding($.NSUTF8StringEncoding)
        );
      }
    }
  }
  $.NSThread.sleepForTimeInterval(0.25);
}
`;

/** wl-paste --watch under a guard that ends it when pi ends. */
export const WL_PASTE_GUARD =
  `wl-paste --watch sh -c 'cat; printf "\\0"' & w=$!; ` +
  `trap 'kill "$w" 2>/dev/null' EXIT INT TERM; ` +
  `while kill -0 "$PPID" 2>/dev/null && kill -0 "$w" 2>/dev/null; do sleep 1; done`;

export const POWERSHELL_SOURCE = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
# Exit with pi: a pi killed without its shutdown must not leave this loop behind.
$parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
try { $last = Get-Clipboard -Raw -Format Text } catch { $last = $null }
while (Get-Process -Id $parent -ErrorAction SilentlyContinue) {
  try { $text = Get-Clipboard -Raw -Format Text } catch { $text = $null }
  if ($null -ne $text -and $text -ne $last) {
    $last = $text
    [Console]::Out.WriteLine((@{ text = $text } | ConvertTo-Json -Compress))
  }
  Start-Sleep -Milliseconds 500
}
`;

/**
 * Watch the clipboard and rewrite recognised copies. Resolves with the watch
 * (whose `backend` `/true` shows) or with the reason no backend is available.
 */
export function startClipboardWatch(options: ClipboardWatchOptions): WatchOutcome {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const hasTool = options.hasTool ?? toolFinder(platform, env);
  const spawnFn = options.spawn ?? defaultSpawn;
  const pollMs = options.pollMs ?? 500;
  const debounceMs = options.debounceMs ?? 120;
  const warn = options.warn ?? (() => undefined);

  const choice = chooseBackend(platform, env, hasTool);
  if (choice.kind === "unavailable") return { ok: false, reason: choice.reason };

  let stopped = false;
  /** Last text seen on the clipboard (ours included). */
  let seen: string | undefined;
  /** Last text we wrote: its read-back is our own change, not the user's. */
  let written: string | undefined;
  let pending: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let poller: ReturnType<typeof setInterval> | undefined;
  let child: ChildHandle | undefined;
  let restarts = 0;

  // The file backend *is* the clipboard in tests and in the e2e: a rewrite must
  // land in the same file the text was read from. Everywhere else pi's own
  // clipboard write is used.
  const write = (text: string): Promise<void> | void => {
    if (choice.kind === "file") {
      writeFileSync(choice.path, text, "utf8");
      return undefined;
    }
    return options.write(text);
  };

  const resolveNow = (text: string): void => {
    // Focus is read when the change is seen, not after the debounce.
    if (options.isActive && !options.isActive()) {
      pending = undefined;
      return;
    }
    pending = text;
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      const latest = pending;
      pending = undefined;
      if (stopped || latest === undefined) return;
      let resolved: string | undefined;
      try {
        resolved = resolveCopiedText(latest, options.record, options.utils);
      } catch {
        return; // never break pi over a clipboard read
      }
      if (resolved === undefined || resolved === latest) return;
      // Record the target before the write lands: the read-back of our own
      // write must not be resolved again (it would be identical anyway, but a
      // backend may echo it with a different line ending).
      seen = resolved;
      written = resolved;
      try {
        Promise.resolve(write(resolved)).then(() => options.onWrite?.(resolved)).catch(() => undefined);
      } catch {
        // pi's clipboard write failed: the clipboard keeps the terminal text
      }
    }, debounceMs);
  };

  const observe = (text: string): void => {
    if (stopped) return;
    if (text === seen) return;
    seen = text;
    if (text === written) return;
    resolveNow(text);
  };

  const backend = choice.kind;

  if (choice.kind === "file") {
    const path = choice.path;
    const read = (): string | undefined => {
      try {
        return existsSync(path) ? readFileSync(path, "utf8") : undefined;
      } catch {
        return undefined;
      }
    };
    seen = read();
    poller = setInterval(() => {
      if (stopped) return;
      const text = read();
      if (text === undefined || text === seen) return;
      observe(text);
    }, Math.min(pollMs, 150));
    return {
      ok: true,
      watch: {
        backend,
        stop: () => {
          stopped = true;
          if (poller !== undefined) clearInterval(poller);
          if (timer !== undefined) clearTimeout(timer);
        },
      },
    };
  }

  if (choice.kind === "osascript" || choice.kind === "powershell" || choice.kind === "wl-paste") {
    const start = (): void => {
      if (stopped) return;
      let command: string;
      let args: string[];
      let split: "line" | "nul" = "line";
      if (choice.kind === "osascript") {
        command = "osascript";
        args = ["-l", "JavaScript", "-e", OSASCRIPT_SOURCE];
      } else if (choice.kind === "powershell") {
        command = "powershell";
        args = ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_SOURCE];
      } else {
        // Each copy is handed to `sh` on stdin; the NUL after it delimits the
        // clipboard text from the next one.
        // The outer `sh` exits with pi ($PPID gone) and takes wl-paste down
        // with it, on pi's own stop (TERM) as well.
        command = "sh";
        args = ["-c", WL_PASTE_GUARD];
        split = "nul";
      }
      let buffered = "";
      const handle = spawnFn(command, args, (chunk) => {
        if (stopped) return;
        buffered += chunk;
        const separator = split === "nul" ? "\0" : "\n";
        for (;;) {
          const index = buffered.indexOf(separator);
          if (index < 0) break;
          const entry = buffered.slice(0, index);
          buffered = buffered.slice(index + 1);
          if (split === "nul") {
            observe(entry);
            continue;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(entry);
          } catch {
            continue; // an empty line or a chatty backend: nothing to read
          }
          const text = (parsed as { text?: unknown } | null)?.text;
          if (typeof text === "string") observe(text);
        }
      });
      if (!handle) {
        crash();
        return;
      }
      child = handle;
      void handle.exited.then(() => {
        if (stopped) return;
        crash();
      });
    };

    const crash = (): void => {
      if (stopped) return;
      child = undefined;
      restarts += 1;
      if (restarts > RESTART_LIMIT) {
        stopped = true;
        warn(`clipboard watcher stopped (${choice.kind} kept exiting)`);
        return;
      }
      setTimeout(() => start(), 250 * restarts);
    };

    start();
    const watch: ClipboardWatch = {
      backend,
      stop: () => {
        stopped = true;
        if (poller !== undefined) clearInterval(poller);
        if (timer !== undefined) clearTimeout(timer);
        child?.kill();
        child = undefined;
      },
    };
    return { ok: true, watch };
  }

  // xclip/xsel are one-shot readers: poll them.
  const command = choice.kind === "xclip" ? "xclip" : "xsel";
  const args = choice.kind === "xclip" ? ["-o", "-selection", "clipboard"] : ["-ob"];
  let reading = false;
  let primed = false;
  const tick = (): void => {
    if (stopped || reading) return;
    reading = true;
    let out = "";
    const handle = spawnFn(command, args, (chunk) => {
      out += chunk;
    });
    if (!handle) {
      reading = false;
      return;
    }
    void handle.exited.then(() => {
      reading = false;
      if (stopped) return;
      // The content present when the watcher starts is not a change.
      if (!primed) {
        primed = true;
        seen = out;
        return;
      }
      if (out !== seen) observe(out);
    });
  };
  poller = setInterval(tick, pollMs);
  tick();

  return {
    ok: true,
    watch: {
      backend,
      stop: () => {
        stopped = true;
        if (poller !== undefined) clearInterval(poller);
        if (timer !== undefined) clearTimeout(timer);
      },
    },
  };
}
