import {NextFunction} from "express";

import {IWorkLenzRequest} from "../../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../../interfaces/worklenz-response";
import taskPhaseNameValidator from "./task-phase-name-validator";

/** Phase updates may change only dates or the sprint goal; a name is validated when one is sent. */
export default function (req: IWorkLenzRequest, res: IWorkLenzResponse, next: NextFunction): IWorkLenzResponse | void {
  if (req.body.name === undefined) return next();
  return taskPhaseNameValidator(req, res, next);
}
