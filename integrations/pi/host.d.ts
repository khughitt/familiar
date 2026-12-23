// The part of pi this extension uses. pi owns these packages and resolves them when it loads
// the extension, so they are not dependencies here; these declarations restate the few
// members index.ts and statusline.js touch, as pi 1.1.0 declares them.
declare module "@earendil-works/pi-coding-agent" {
  export interface Model {
    id: string;
    reasoning: boolean;
  }

  export interface ExtensionContext {
    mode: "tui" | "rpc" | "json" | "print";
    cwd: string;
    model: Model | undefined;
    sessionManager: { getSessionId(): string };
    getContextUsage(): { percent: number | null } | undefined;
    ui: {
      setFooter(factory: (
        tui: { requestRender(): void },
        theme: { fg(color: "error" | "dim", text: string): string },
        footerData: {
          onBranchChange(callback: () => void): () => void;
          getExtensionStatuses(): ReadonlyMap<string, string>;
        },
      ) => { render(width: number): string[]; invalidate(): void; dispose?(): void }): void;
    };
  }

  export type ExtensionEvent =
    | "session_start" | "session_shutdown"
    | "agent_start" | "agent_end" | "agent_settled" | "turn_end" | "tool_execution_end" | "model_select"
    | "thinking_level_select" | "session_compact" | "session_tree";

  export interface ExtensionAPI {
    // pi declares one overload per event name; statusline.js registers a list of them in a loop.
    on(event: ExtensionEvent, handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
    getThinkingLevel(): string;
  }
}

declare module "@earendil-works/pi-tui" {
  export function truncateToWidth(text: string, maxWidth: number, ellipsis?: string): string;
}
