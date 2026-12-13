/** Identity theme: keeps rendered text free of ANSI so tests can read it. */
export const identityTheme: Record<string, (text: string) => string> = {
  bold: (t) => t,
  italic: (t) => t,
  heading: (t) => t,
  code: (t) => t,
  codeBlock: (t) => t,
  codeBlockBorder: (t) => t,
  listBullet: (t) => t,
  quote: (t) => t,
  quoteBorder: (t) => t,
  hr: (t) => t,
  link: (t) => t,
  linkUrl: (t) => t,
  strikethrough: (t) => t,
  underline: (t) => t,
};

export const editorTheme = {
  borderColor: (t: string) => t,
  selectList: {
    selectedPrefix: (t: string) => t,
    selectedText: (t: string) => t,
    description: (t: string) => t,
    scrollInfo: (t: string) => t,
    noMatch: (t: string) => t,
  },
};

export async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 30));
}
