export interface ISerializeCallback {
  (error: string | null, user: { id: string | null; access_epoch?: number } | null): void;
}
