export interface ISocketSession {
  session?: {
    passport?: { user?: { id: string; access_epoch?: number } }
  }
}
