import express from "express";
import OrganizationJoinController from "../../controllers/organization-join-controller";
import OnboardingController from "../../controllers/onboarding-controller";
import noLinksInNameValidator from "../../middlewares/validators/no-links-in-name-validator";
import safeControllerFunction from "../../shared/safe-controller-function";

const onboardingApiRouter = express.Router();

onboardingApiRouter.post(
  "/account-setup",
  noLinksInNameValidator("team_name"),
  safeControllerFunction(OnboardingController.setupAccountFromTemplate),
);

onboardingApiRouter.get("/discover", safeControllerFunction(OrganizationJoinController.discover));
onboardingApiRouter.post("/join", safeControllerFunction(OrganizationJoinController.requestToJoin));
onboardingApiRouter.post("/accept-invitation", safeControllerFunction(OrganizationJoinController.acceptInvitation));

export default onboardingApiRouter;
