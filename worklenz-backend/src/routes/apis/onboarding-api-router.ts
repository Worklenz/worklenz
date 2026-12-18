import express from "express";
import OrganizationJoinController from "../../controllers/organization-join-controller";
import OnboardingController from "../../controllers/onboarding-controller";
import safeControllerFunction from "../../shared/safe-controller-function";

const onboardingApiRouter = express.Router();

onboardingApiRouter.post(
  "/account-setup",
  safeControllerFunction(OnboardingController.setupAccountFromTemplate),
);

onboardingApiRouter.get("/discover", safeControllerFunction(OrganizationJoinController.discover));
onboardingApiRouter.post("/join", safeControllerFunction(OrganizationJoinController.requestToJoin));

export default onboardingApiRouter;
