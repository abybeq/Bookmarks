// Messages between the new tab page and the background sync service.
// Kept in a tiny file so the page does not load the sync engine itself.

export type RaindropMessage =
  | { type: 'raindrop:connect' }
  | { type: 'raindrop:sync'; reason: 'open' | 'manual' }
  | { type: 'raindrop:disconnect' }
  | { type: 'raindrop:link'; folderId: string }
  | { type: 'raindrop:unlink'; folderId: string; deleteInRaindrop: boolean }
  | { type: 'raindrop:resolve'; confirm: boolean };

export interface RaindropReply { ok: boolean; error?: string }
