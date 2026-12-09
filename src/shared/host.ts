import type { Language } from './model'
import type { StorageAdapter } from './storage'

/** A project detection result supplied by the host integration. */
export interface HostProject {
  name: string
  path?: string
}

export type SendToChatResult = 'sent' | 'copied' | 'unavailable'

export interface SendToChatMeta {
  kind: 'note' | 'tasks' | 'selection'
  title?: string
}

/**
 * The only contract the shared notepad needs from its host. Both the DSH panel
 * and the Codex MCP-App adapter implement it; everything below this line is
 * host-agnostic.
 */
export interface SideNoteHost {
  /** Persistent, profile-scoped storage. */
  storage: StorageAdapter
  /** Initial language when the user has never picked one. */
  language?: Language
  /** Current project, or null outside a project workspace. */
  project?: () => HostProject | null
  /** Notify the panel when the host's active project changes. */
  onProjectChange?: (listener: () => void) => () => void
  /**
   * Hands text to the host's AI conversation. Integrations that cannot reach a
   * composer may copy the text instead and report `copied`.
   */
  sendToChat?: (text: string, meta: SendToChatMeta) => Promise<SendToChatResult> | SendToChatResult
  /** Version label shown in Settings → About. */
  hostLabel?: string
}

export interface SideNoteHandle {
  dispose: () => void
  /** Opens a note (used by host shortcuts or agent tooling). */
  openNote: (id: string) => void
  /** Persists pending edits immediately. */
  flush: () => Promise<void>
}
