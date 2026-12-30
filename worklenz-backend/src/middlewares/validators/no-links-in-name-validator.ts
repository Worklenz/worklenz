import { NextFunction, Request, Response } from "express";

import { ServerResponse } from "../../models/server-response";
import { containsLink, getLinkInNameMessage } from "../../shared/name-link-policy";

/** Rejects links in the given body fields. These names are shown in emails sent from our own domain. */
export default function noLinksInNameValidator(...fields: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (fields.some(field => containsLink(req.body?.[field])))
      return res.status(200).send(new ServerResponse(false, null, getLinkInNameMessage(req.headers["accept-language"])));
    return next();
  };
}
