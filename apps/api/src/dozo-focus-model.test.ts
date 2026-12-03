import { MODEL_REQUIRED_SEND_ERROR } from "@rakazo/core";
import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  promptFocus: vi.fn(),
  chooseFocus: vi.fn(),
  modelSetup: vi.fn(),
  botsRunOwnModels: vi.fn(),
}));
vi.mock("./account/onboarding.js", () => ({
  promptFocus: fake.promptFocus,
  chooseFocus: fake.chooseFocus,
}));
vi.mock("./routes/shared.js", () => ({
  modelSetup: fake.modelSetup,
  botsRunOwnModels: fake.botsRunOwnModels,
}));

import { dozoFocus } from "./dozo-focus-model.js";

const deps = { marker: "router" } as never;
const onboardingDeps = { marker: "onboarding" } as never;
const actor = {
  userId: "ada",
  spaceId: "space-1",
  email: "ada@example.com",
  isDeploymentOwner: false,
};
const focus = dozoFocus(deps);

beforeEach(() => {
  vi.resetAllMocks();
  fake.modelSetup.mockResolvedValue({ needsModel: true });
  fake.botsRunOwnModels.mockResolvedValue(false);
});

it("posts no focus card for a bot that has no model to run on", async () => {
  await focus.promptFocus(onboardingDeps, actor, "bot-1");
  expect(fake.botsRunOwnModels).toHaveBeenCalledWith(deps, actor, ["bot-1"]);
  expect(fake.promptFocus).not.toHaveBeenCalled();
});

it("posts the focus card once a main model is there", async () => {
  fake.modelSetup.mockResolvedValue({ needsModel: false });
  await focus.promptFocus(onboardingDeps, actor, "bot-1");
  expect(fake.promptFocus).toHaveBeenCalledWith(onboardingDeps, actor, "bot-1");
});

it("refuses an answer to an earlier card as a send is refused, while there is no model", async () => {
  await expect(focus.chooseFocus(onboardingDeps, actor, "bot-1", "inbox")).rejects.toMatchObject({
    kind: "BAD_REQUEST",
    message: MODEL_REQUIRED_SEND_ERROR,
  });
  expect(fake.chooseFocus).not.toHaveBeenCalled();
});

it("answers the card of a bot that runs its own model", async () => {
  fake.botsRunOwnModels.mockResolvedValue(true);
  await focus.chooseFocus(onboardingDeps, actor, "bot-1", "inbox");
  expect(fake.chooseFocus).toHaveBeenCalledWith(onboardingDeps, actor, "bot-1", "inbox");
});
