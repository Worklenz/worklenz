/** Sent with filtered reports while the organization counts approved time only. */
export interface IApprovedOnlyMeta {
  /** False when an Owner or Admin asked for all logged time. */
  applied: boolean;
  can_show_all: boolean;
  pending_seconds: number;
}

export interface IServerResponse<T> {
  approved_only?: IApprovedOnlyMeta;
  done: boolean;
  title?: string;
  message?: string;
  body: T;
}
