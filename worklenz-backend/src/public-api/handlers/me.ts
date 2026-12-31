import { Response } from "express";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { PublicApiError } from "../errors";
import { plainText } from "../text";

export const getMe = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !user?.team_id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  return res.status(200).json({
    user: {
      id: user.id,
      name: plainText(user.name),
      email: user.email ?? null,
      role: user.role_name ?? (user.owner ? "Owner" : user.is_admin ? "Admin" : "Member"),
    },
    team: {
      id: auth.teamId,
      name: plainText(user.team_name),
      organization_id: auth.organizationId,
    },
    scopes: [...auth.scopes],
    webhooks: false,
  });
};
