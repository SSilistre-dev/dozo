**[Try Dozo free → app.dozo.bot](https://app.dozo.bot/sign-up?lang=en)** · [Download](https://github.com/SSilistre-dev/dozo/releases/latest) · [Self-host](#run-it-yourself)

# AI bots with their own computer. They ask before they act.

**Asks before it sends, pays or signs in · Backup models take over when one runs out · Your own model key, on our server, yours or your desktop**

![A chat with a bot in Dozo: the bot plans an email, drafts it and waits for approval](/dozo/brand/assets/readme/chat.png)

If you want this kind of bot on your own server, a ⭐ helps other people find it.

Dozo gives you bots that stay around. Each one keeps its conversation, its memory and its routines,
and works on a computer of its own. You talk to them like teammates, alone or in a group, and they
ask before they do anything that matters. This repository is the source code.

## Features

- A computer for every bot: a real browser on a sandboxed machine
- Watch a bot's screen, take control, hand it back
- Routines that run a bot on a schedule
- Memory the bots read and keep up to date between chats
- Group chats where several bots answer one request
- Approvals before consequential actions
- Any model: connect an OpenAI-compatible server or another provider with your own keys, spread over several connections that take over from one another, or run a local model
- Bots that use your own computer, each command approved first
- Your data on your computer: the desktop app can run the server locally, so chats and files are stored there; what is sent to a model goes to the provider you chose (a local model stays on the computer)
- Exports and housekeeping: export a chat, edit and pin messages, set quiet hours, see usage and an activity log, back up and restore
- Skills and MCP servers to give bots more tools
- Spaces to share bots with other people
- Web app and desktop app (macOS, Windows, Linux), talking to the same server

### Every bot gets a computer

A sandboxed machine with a real browser. Open its screen, take control to sign in somewhere, and
hand it back.

![A bot's computer with a browser open, and the controls to take over or hand back](/dozo/brand/assets/readme/computer.png)

### Bots that work together

Put bots in a group and give them one request. Each answers with its own part.

![A group chat where three bots split a launch checklist](/dozo/brand/assets/readme/group.png)

### Routines

Give a bot a standing instruction and a schedule. Its routines sit beside the chat, next to its
computer.

![A bot's panel with its computer and two scheduled routines](/dozo/brand/assets/readme/routines.png)

### A character for each bot

Every bot has a face you can tell apart at a glance. Pick the shape and the colour.

![The avatar studio with six bot characters and a colour picker](/dozo/brand/assets/readme/avatar.png)

## Use it

**Hosted.** [dozo.bot](https://dozo.bot), sign-up is open: [app.dozo.bot](https://app.dozo.bot). A free plan uses your own model connection and your own computer for the bots.

**Desktop app.** [Latest release](https://github.com/SSilistre-dev/dozo/releases/latest) for macOS,
Windows and Linux. "Use the server on this computer" runs the server on your machine and stores
chats and files there; what is sent to a model goes to the provider you chose. The macOS app is signed; the Windows and Linux builds are not signed yet.

### Run it yourself

You need Docker with the Compose v2 plugin (2.24.4 or newer), and `git`, `make`, `tar`, `rsync`,
`nc`, `openssl` and `curl`. The build needs network access and several GB of RAM.

```
git clone https://github.com/SSilistre-dev/dozo.git
cd dozo
make up
```

`make up` builds the images, starts the stack on `127.0.0.1` and prints the address. Create an
account there and connect a model. `make down` stops it and keeps the data. Details:
[dozo/docker/README.md](/dozo/docker/README.md). Running it on a server:
[dozo/deploy/README.md](/dozo/deploy/README.md).

## Project

- [Contributing](/.github/CONTRIBUTING.md)
- [Reporting a vulnerability](/.github/SECURITY.md)
- Licence: Dozo's own files are under the [Elastic License 2.0](/dozo/LICENSE), upstream's files
  under the [Apache License 2.0](/LICENSE). You may run and change Dozo, also inside your company;
  you may not offer it to others as a hosted or managed service. Which file is under which licence:
  [dozo/NOTICE](/dozo/NOTICE)

Dozo is an independent fork of [Rakazo](https://github.com/elie222/rakazo) (Apache-2.0). It is not
affiliated with or endorsed by the Rakazo project. How the fork is organised:
[dozo/README.md](/dozo/README.md).
