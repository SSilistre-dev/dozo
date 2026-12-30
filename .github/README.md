**[Try Dozo free → app.dozo.bot](https://app.dozo.bot/sign-up?lang=en)** · [Download](https://github.com/SSilistre-dev/dozo/releases/latest) · [Self-host](#run-it-yourself)

# AI bots with their own computer. They ask before they act.

**Asks before it sends, pays or signs in · Backup models take over when one runs out · Your own model key, on our server, yours or your desktop**

![A chat with a bot in Dozo: the bot plans an email, drafts it and waits for approval](/dozo/brand/assets/readme/chat.png)

<details>
<summary>Try the draft in chat · Türkçe · 简体中文 · 日本語 · ไทย · Tiếng Việt</summary>

[Open Dozo](https://app.dozo.bot) or [run it locally](#run-it-yourself). Connect a model, open
your first bot's chat and try this. You can leave your inbox disconnected.

> Our pricing changes on April 1. Draft a two-sentence email that points readers to the pricing
> page. Keep the draft in this chat.

Now ask _“Can you make it less formal?”_ You can [pin the version you like](/dozo/README.md#pinned-messages).
If you later connect an inbox, check **Approvals** in the bot's settings. As the bot's owner,
choose [Always ask](/dozo/README.md#a-bots-trust-level) to review each email before the bot sends
it, even if you previously allowed that tool.

**[Türkçe](https://dozo.bot/tr/)**

[Dozo’yu açın](https://app.dozo.bot) veya [yerel kurulumda](#run-it-yourself) `make up` komutunun
gösterdiği adrese gidin. Bir model bağlayın ve ilk botunuza şunu yazın.

> 1 Nisan’daki fiyat değişikliğini iki cümlelik bir e-postayla duyur. Okurları fiyat sayfasına
> yönlendir. Taslak sohbette kalsın.

**简体中文**

[打开 Dozo](https://app.dozo.bot)，或[在本机部署](#run-it-yourself)后打开 `make up` 显示的网址。
连接模型后，试着给第一个机器人发送这条消息。

> 请用两句话起草一封邮件，通知大家价格将于 4 月 1 日调整，并引导读者查看价格页面。草稿只留在对话里。

**日本語**

[Dozo を開く](https://app.dozo.bot)か、[ローカルで起動](#run-it-yourself)して `make up` が表示した URL を開きます。
モデルを接続し、最初のボットにこう頼んでみてください。

> 4 月 1 日の料金変更を知らせるメールを 2 文で書いて。料金ページを案内して、下書きはこのチャットに残して。

**ไทย**

[เปิด Dozo](https://app.dozo.bot) หรือ[ติดตั้งในเครื่อง](#run-it-yourself) แล้วเปิดลิงก์ที่คำสั่ง `make up` แสดงในเทอร์มินัล
เชื่อมต่อโมเดลแล้วลองส่งข้อความนี้ให้บอตตัวแรก

> ช่วยร่างอีเมลสองประโยคเพื่อแจ้งการปรับราคาในวันที่ 1 เมษายน ชวนผู้อ่านไปดูหน้าราคา แล้วเก็บฉบับร่างไว้ในแชตนี้

**Tiếng Việt**

[Mở Dozo](https://app.dozo.bot) hoặc [cài đặt trên máy](#run-it-yourself) rồi mở địa chỉ mà lệnh `make up` hiển thị.
Kết nối một mô hình rồi gửi tin nhắn sau cho trợ lý đầu tiên.

> Soạn email hai câu thông báo thay đổi giá từ ngày 1 tháng 4 và mời người đọc xem trang giá. Giữ bản nháp trong cuộc trò chuyện này.

</details>

<details>
<summary>Export the conversation as Markdown from the terminal</summary>

In the checkout, run `node dozo/cli/dozo.mjs help` with Node.js 20 or newer. The CLI needs no
package installation.

Create a token under **Settings → General → Security → Access tokens** on the server where you
wrote the draft. With macOS Keychain or Linux `secret-tool`, paste it at the `login` prompt.
For a local server, substitute the address printed by `make up`. Replace `Sora` with a name or
ID from `bots`.

```sh
node dozo/cli/dozo.mjs login --server https://app.dozo.bot
node dozo/cli/dozo.mjs bots
node dozo/cli/dozo.mjs export Sora
```

`export` prints the bot's main chat as Markdown. The token can only reach bots you own in that
Space. The [CLI guide](/dozo/cli/README.md) covers other chats and systems without a keychain.

</details>

<details>
<summary>How a message reaches your bot</summary>

The [React web app](/apps/web), [Tauri desktop app](/dozo/desktop/README.md) and
[Expo mobile app](/dozo/mobile/README.md) share a Hono and oRPC backend. When you send a message,
the API checks permissions, saves it in PostgreSQL and [starts the run](/docs/run-execution.md).
A worker can pick up interrupted work. After a write commits, the server signals the clients
to fetch changes.

The desktop app opens the hosted service by default. Choose **Change Server…** and then
**Use the server on this computer** to [run a local server](/dozo/desktop/README.md#the-server-on-this-computer)
without Docker. Chats and files stay on that machine. A remote model provider still receives
the input you send to its model.

[Trace an API request](/docs/architecture.md#one-call-end-to-end) · [Bot API reference](/dozo/api/openapi.yaml) · [How Dozo builds on Rakazo](/dozo/README.md#principle)

</details>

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
