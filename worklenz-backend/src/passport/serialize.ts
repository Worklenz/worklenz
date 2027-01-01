import {ISerializeCallback} from "../interfaces/serialize-callback";
import {IPassportSession} from "../interfaces/passport-session";

/**
 * Parse the user id to deserialize function. Password logins also store the access epoch they read
 * together with the password: if the account's access is revoked while the login is still running,
 * the session it creates afterwards no longer matches and is refused.
 */
export function serialize($user: IPassportSession, done: ISerializeCallback) {
  const id = $user?.id ?? null;
  done(null, typeof $user?.access_epoch === "number" ? { id, access_epoch: $user.access_epoch } : { id });
}
