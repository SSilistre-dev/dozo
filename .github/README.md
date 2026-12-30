<h1 align="center"><a href="https://dozo.bot/"><img src="/dozo/brand/assets/readme/logo.png" alt="Dozo" width="180"></a></h1>

<p align="center"><strong>AI bots that can use a computer and run tasks on a schedule.</strong></p>

<p align="center">
  <a href="https://app.dozo.bot/sign-up?lang=en">Try on the web</a> ·
  <a href="https://github.com/SSilistre-dev/dozo/releases/latest">Download for desktop</a> ·
  <a href="https://apps.apple.com/app/dozo-bot/id6837702832">Get the iPhone app</a> ·
  <a href="#run-it-yourself">Self-host</a>
</p>

> Every Monday, check `signups.csv` for new customers and draft an email about the pricing change. Let me review it before you send it.

![Sora finds 14 signups, revises the email after a request for a less formal tone, and waits for approval in the chat.](/dozo/brand/assets/readme/routines.png)

## How it works

- **Give your bot a job.** Choose a model, describe the task in chat, and add the files it needs. For recurring work, set a schedule and review each run in the conversation.
- **Watch it work.** Each Space can have a [computer with a browser, files, and a terminal](/dozo/brand/assets/readme/computer.png). Take over to sign in or handle a step yourself, then hand it back.
- **Bring in your team.** [Group chats](/dozo/brand/assets/readme/group.png) let people and bots work in the same conversation. A teammate can review a draft and ask for changes right there.

## Choose where to start

| | Getting started |
| --- | --- |
| [Web](https://app.dozo.bot/sign-up?lang=en) | Create an account and start a chat in your browser. |
| [Desktop](https://github.com/SSilistre-dev/dozo/releases/latest) | Download Dozo for macOS (Apple silicon), Windows (x64), or Linux (AppImage or `.deb`). Choose the local server to keep chats and files on your machine. |
| [iPhone](https://apps.apple.com/app/dozo-bot/id6837702832) | Follow runs and review your bot’s work on the go. |

On the free plan, connect your own model. Your provider receives model requests and may charge for usage. You can chat without giving bots computer access. To let them work on your machine, turn on **Let Bots Use This Computer** in the desktop app.

## Run it yourself

You'll need Git, Make, and Docker with Compose v2.24.4 or later. Check that the [host tools](/dozo/docker/README.md#host-requirements) are available too (`bash`, `tar`, `rsync`, `nc`, `openssl`, and `curl`). The first build needs internet access and several GB of RAM.

```sh
git clone https://github.com/SSilistre-dev/dozo.git
cd dozo
make up
```

Open the local URL printed by `make up`, create an account, and connect a model. Run `make down` to stop the services and keep your data.

See the [Docker guide](/dozo/docker/README.md) for configuration and troubleshooting or the [deployment guide](/dozo/deploy/README.md) for running a public server.

## Contributing

Read the [contributor guide](/.github/CONTRIBUTING.md) and [how the fork is maintained](/dozo/README.md). For security issues, follow the [private reporting instructions](/.github/SECURITY.md).

## License

Dozo is source available. The [Elastic License 2.0](/dozo/LICENSE) covers Dozo's own files and restricts offering the software as a hosted or managed service. Upstream code retains its [Apache License 2.0](/LICENSE). See the [notice](/dozo/NOTICE) for details.

Dozo is an independent fork of [Rakazo](https://github.com/elie222/rakazo) and is not affiliated with or endorsed by the Rakazo project.
