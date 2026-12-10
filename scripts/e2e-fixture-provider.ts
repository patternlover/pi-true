/**
 * Test-only provider for the real-pi e2e scripts (scripts/e2e-pi-*.py).
 *
 * Loaded with `-e`, next to the extension under test, so a pty-driven pi can
 * render a real assistant transcript with no network: a faux provider streams
 * one fixed Markdown answer (PI_TRUE_COPY_E2E_ANSWER) and reports cost and
 * usage as zero. Every response is the same text, so a retry is harmless.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, registerFauxProvider } from "@earendil-works/pi-ai";

const PROVIDER = "e2e";
const MODEL = "fixture";

export default function (pi: ExtensionAPI): void {
  const answer = process.env.PI_TRUE_COPY_E2E_ANSWER ?? "e2e fixture answer";
  const faux = registerFauxProvider({
    api: "e2e-fixture",
    provider: PROVIDER,
    models: [
      {
        id: MODEL,
        name: "E2E Fixture",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ],
  });
  faux.setResponses([
    (_context, _options, _state, model) => ({
      ...fauxAssistantMessage(answer),
      provider: model.provider,
      api: model.api,
      model: model.id,
    }),
  ]);
  pi.registerProvider(PROVIDER, {
    name: "E2E Fixture",
    baseUrl: "http://127.0.0.1:0",
    apiKey: "fixture",
    api: faux.api,
    models: [
      {
        id: MODEL,
        name: "E2E Fixture",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ],
  });
}
