import express from "express";
import OnboardingController from "../../controllers/onboarding-controller";
import noLinksInNameValidator from "../../middlewares/validators/no-links-in-name-validator";
import safeControllerFunction from "../../shared/safe-controller-function";

const onboardingApiRouter = express.Router();

onboardingApiRouter.post(
  "/account-setup",
  noLinksInNameValidator("team_name"),
  safeControllerFunction(OnboardingController.setupAccountFromTemplate),
);

export default onboardingApiRouter;
