import {
  canAddCustomAgent,
  cancelCliLogin,
  cliHomeConnection,
  isAgentProvider,
  readCliTools,
  removeCustomAgent,
  saveAgentConnection,
  saveCustomAgent,
  sendCliLoginCode,
  startCliAccountLogin,
} from "@rakazo/adapters";
import { persistModelCredential } from "./models/model-credentials.js";
import type { RouterContext } from "./routes/context.js";

/**
 * The provider tools on the person's own computer that can run as their models (cli-models in
 * adapters), and the agents the person adds there. Only a server the desktop app runs there offers
 * any. Each change, a sign-in step included, signals only their own apps, on the roster stream.
 */
export function dozoCliAccountsRoutes(ctx: RouterContext) {
  const { deps, authed, codexCatalog } = ctx;
  const cliDeps = { prisma: deps.prisma, secretStore: deps.secrets };
  const changed = (userId: string) => {
    void deps.events?.publishRosterChange?.({ userIds: [userId] });
  };
  const tools = async (userId: string) => {
    const [list, canAddAgent] = await Promise.all([
      readCliTools(cliDeps, userId),
      canAddCustomAgent(cliDeps, userId),
    ]);
    return { tools: list, canAddAgent };
  };
  return {
    dozoCliAccounts: {
      list: authed.dozoCliAccounts.list.handler(({ context }) => tools(context.actor.userId)),
      connect: authed.dozoCliAccounts.connect.handler(async ({ context, input }) => {
        const connection = await cliHomeConnection(cliDeps, context.actor.userId, input.provider, {
          consent: input.consent === true,
          termsConsent: input.termsConsent === true,
          deviceId: input.deviceId,
        });
        const save = () =>
          persistModelCredential(
            deps,
            context.actor,
            {
              ...connection,
              credentialId: null,
              keepExistingDefault: true,
              signal: context.signal,
            },
            codexCatalog,
          );
        // An agent's mode is turned on by connecting it, after the person agreed (adapters). One on
        // their own computer has no mode here: that computer's app declaring it is the mode.
        if (isAgentProvider(connection.provider) && !input.deviceId)
          await saveAgentConnection(deps.prisma, context.actor.userId, connection.provider, save);
        else await save();
        changed(context.actor.userId);
        return tools(context.actor.userId);
      }),
      addAccount: authed.dozoCliAccounts.addAccount.handler(async ({ context, input }) => {
        const { actor } = context;
        await startCliAccountLogin(cliDeps, actor.userId, input.provider, {
          // The sign-in ends after this request: the account is saved when the tool says so.
          save: async (connection) => {
            await persistModelCredential(
              deps,
              actor,
              { ...connection, credentialId: null, keepExistingDefault: true },
              codexCatalog,
            );
          },
          changed: () => changed(actor.userId),
        });
        return tools(actor.userId);
      }),
      sendCode: authed.dozoCliAccounts.sendCode.handler(({ context, input }) => {
        sendCliLoginCode(context.actor.userId, input.provider, input.code);
        return tools(context.actor.userId);
      }),
      cancelLogin: authed.dozoCliAccounts.cancelLogin.handler(async ({ context, input }) => {
        await cancelCliLogin(context.actor.userId, input.provider);
        changed(context.actor.userId);
        return tools(context.actor.userId);
      }),
      saveAgent: authed.dozoCliAccounts.saveAgent.handler(async ({ context, input }) => {
        const { id, ...agent } = input;
        await saveCustomAgent(cliDeps, context.actor.userId, agent, id);
        changed(context.actor.userId);
        return tools(context.actor.userId);
      }),
      removeAgent: authed.dozoCliAccounts.removeAgent.handler(async ({ context, input }) => {
        await removeCustomAgent(cliDeps, context.actor.userId, input.id);
        changed(context.actor.userId);
        return tools(context.actor.userId);
      }),
    },
  };
}
