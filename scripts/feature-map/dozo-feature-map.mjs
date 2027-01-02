/** The fork's own routes and screens (`dozo-*` files and the routes its rules add), beside upstream's areas. */
export const dozoArea = {
  area: "Dozo",
  features: [
    {
      id: "dozo-account-pages",
      name: "Verify an email address and link a hosted account",
      web: ["/verify-email", "/dozo/hosted-login"],
      mobile: [],
      exact: [],
      status: "missing",
    },
    {
      id: "dozo-admin",
      name: "Operator admin pages",
      web: ["/admin/*"],
      mobile: [],
      exact: [],
      status: "n/a",
      gap: "The operator uses the web.",
    },
    {
      id: "dozo-mobile-settings",
      name: "Access tokens, activity log, command rules, feedback, phone link and usage",
      web: [],
      mobile: [
        "(settings)/dozo-access-tokens",
        "(settings)/dozo-activity",
        "(settings)/dozo-commands",
        "(settings)/dozo-feedback",
        "(settings)/dozo-phone",
        "(settings)/dozo-usage",
      ],
      exact: [],
      status: "missing",
    },
    {
      id: "dozo-mobile-chat",
      name: "Share a bot, edit a message, replay and pairing a phone",
      web: [],
      mobile: ["dozo-bot-share", "dozo-edit-message", "dozo-pair", "dozo-replay"],
      exact: [],
      status: "missing",
    },
    {
      id: "dozo-computer-files",
      name: "Browse, preview, download and upload a bot's computer files",
      web: [],
      mobile: ["dozo-computer-files"],
      exact: [],
      status: "missing",
    },
  ],
};
