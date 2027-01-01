import express from "express";

import ApiKeysController from "../../controllers/api-keys-controller";
import safeControllerFunction from "../../shared/safe-controller-function";

const apiKeysApiRouter = express.Router();

apiKeysApiRouter.post("/", safeControllerFunction(ApiKeysController.create));
apiKeysApiRouter.get("/", safeControllerFunction(ApiKeysController.listOwn));
apiKeysApiRouter.get("/team", safeControllerFunction(ApiKeysController.listTeam));
apiKeysApiRouter.delete("/:id", safeControllerFunction(ApiKeysController.revoke));

export default apiKeysApiRouter;
