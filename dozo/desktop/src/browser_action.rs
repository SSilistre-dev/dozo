//! One action on a node of the bot's current page. The check and the action run together
//! in a world the site's scripts cannot change. Only a fixed verdict leaves that world.

use std::collections::HashSet;

use serde_json::{Value, json};

use super::{Pipe, web_address};

pub(super) const METHOD: &str = "Dozo.guardedAction";

pub(super) fn valid(command: &Value, local: bool) -> bool {
    let p = &command["params"];
    let origin = p["origin"].as_str().unwrap_or_default();
    command.as_object().is_some_and(|c| c.len() == 2)
        && p["backendNodeId"]
            .as_u64()
            .is_some_and(|id| id > 0 && id <= i32::MAX as u64)
        && web_address(origin, local)
        && same_origin(origin, p)
        && match p["kind"].as_str() {
            Some("click") => p.get("text").is_none(),
            Some("fill" | "type") => p["text"].is_string(),
            _ => false,
        }
}

pub(super) fn same_origin(address: &str, p: &Value) -> bool {
    tauri::Url::parse(address).is_ok_and(|url| {
        matches!(url.scheme(), "https" | "http")
            && url.username().is_empty()
            && url.password().is_none()
            && p["origin"] == url.origin().ascii_serialization()
    })
}

// A page may be busy long after the server has taken the event that said so. Keep watching
// through the last write to the pipe, even if a navigation finishes on the very same URL.
#[derive(Default)]
pub(super) struct Page {
    pub(super) dialog: bool,
    loading: HashSet<String>,
    scheduled: HashSet<String>,
}

impl Page {
    pub(super) fn observe(&mut self, method: &str, params: &Value) -> bool {
        let id = params["frameId"].as_str().unwrap_or_default();
        match method {
            "Page.javascriptDialogOpening" => self.dialog = true,
            "Page.javascriptDialogClosed" => self.dialog = false,
            "Page.frameStartedLoading" => {
                self.loading.insert(id.to_owned());
            }
            "Page.frameStoppedLoading" => {
                self.loading.remove(id);
            }
            "Page.frameScheduledNavigation" => {
                self.scheduled.insert(id.to_owned());
            }
            "Page.frameClearedScheduledNavigation" => {
                self.scheduled.remove(id);
            }
            "Page.frameDetached" => {
                self.loading.remove(id);
                self.scheduled.remove(id);
            }
            "Page.frameNavigated"
            | "Page.navigatedWithinDocument"
            | "Page.frameStartedNavigating" => {}
            _ => return false,
        }
        true
    }
}

pub(super) type Watch = tokio::sync::watch::Receiver<Page>;

pub(super) fn ready(watch: &Watch) -> bool {
    let page = watch.borrow();
    !page.dialog && page.loading.is_empty() && page.scheduled.is_empty() && !page.has_changed()
}

// Keep the event signals the adapter uses, without page addresses, dialog text or prompt values.
pub(super) fn signal(mut event: Value) -> Value {
    event["params"] = match (event["method"].as_str(), event["params"]["type"].as_str()) {
        (
            Some("Page.javascriptDialogOpening"),
            Some(kind @ ("alert" | "confirm" | "prompt" | "beforeunload")),
        ) => {
            json!({ "type": kind })
        }
        _ => json!({}),
    };
    event
}

fn changed() -> Value {
    json!({ "applied": false, "reason": "changed" })
}

pub(super) fn uncertain() -> Value {
    json!({ "applied": false, "reason": "uncertain" })
}

pub(super) async fn apply(pipe: &Pipe, session: &str, address: &str, p: &Value) -> Value {
    let page = pipe.page.subscribe();
    if !same_origin(address, p)
        || pipe.session.lock().unwrap().as_deref() != Some(session)
        || !ready(&page)
    {
        return changed();
    }
    match run(pipe, session, &page, address, p).await {
        Ok(answer) => answer,
        Err(_) if !ready(&page) => changed(),
        Err(_) => json!({ "applied": false, "reason": "unreadable" }),
    }
}

async fn run(
    pipe: &Pipe,
    session: &str,
    page: &Watch,
    address: &str,
    p: &Value,
) -> Result<Value, String> {
    let call = |method, params| pipe.exchange(method, params, Some(session), Some(page), None);
    let tree = call("Page.getFrameTree", json!({})).await?;
    let top = &tree["frameTree"];
    let frame = &top["frame"];
    let id = frame["id"].as_str().ok_or("no top frame")?;
    if frame.get("parentId").is_some()
        || frame.get("unreachableUrl").is_some()
        || frame["securityOrigin"] != p["origin"]
        || frame["url"] != address.split('#').next().unwrap_or_default()
        || top.get("childFrames").is_some_and(|v| v != &json!([]))
    {
        return Ok(changed());
    }
    let world = json!({ "frameId": id, "worldName": "dozo-action" });
    let created = call("Page.createIsolatedWorld", world).await?;
    let context = created["executionContextId"].as_u64().ok_or("no world")?;
    let resolve = json!({ "backendNodeId": p["backendNodeId"], "executionContextId": context });
    let Ok(node) = call("DOM.resolveNode", resolve).await else {
        return Ok(changed());
    };
    let object = node["object"]["objectId"].as_str().ok_or("no node")?;
    let invoke = json!({
        "objectId": object, "functionDeclaration": APPLY, "returnByValue": true, "silent": true,
        "arguments": [{ "value": p["kind"] }, { "value": p["origin"] },
                      { "value": p["text"] }, { "value": address }]
    });
    let mut started = false;
    let result = pipe
        .exchange(
            "Runtime.callFunctionOn",
            invoke,
            Some(session),
            Some(page),
            Some(&mut started),
        )
        .await;
    let Ok(answer) = result else {
        return Ok(if started { uncertain() } else { changed() });
    };
    let _ = call("Runtime.releaseObject", json!({ "objectId": object })).await;
    if answer.get("exceptionDetails").is_some() || answer["result"]["type"] != "string" {
        return Ok(uncertain());
    }
    match answer["result"]["value"].as_str() {
        Some("applied") => Ok(json!({ "applied": true })),
        Some(reason @ ("payment" | "changed" | "field" | "unreadable")) => {
            Ok(json!({ "applied": false, "reason": reason }))
        }
        _ => Ok(uncertain()),
    }
}

// No focus, simulated keystrokes or coordinate input: any of those could give a page a chance
// to switch the recipient. All four arguments are data, never part of this program.
const APPLY: &str = concat!(
    r#"function (kind, origin, text, address) {
  "use strict";
  if (window !== top || window.origin !== origin || location.origin !== origin
      || location.href !== address || document.readyState !== "complete"
      || !(this instanceof HTMLElement) || this.ownerDocument !== document
      || this.getRootNode() !== document || !this.isConnected || this.shadowRoot
      || window.length || document.querySelector('iframe,frame,object,embed,fencedframe,meta[http-equiv="refresh" i]'))
    return "changed";
  if (document.querySelector('dialog[open], [aria-modal="true" i], [role="dialog" i], [role="alertdialog" i]')
      || this.closest('[hidden], [inert], [aria-hidden="true" i], [aria-disabled="true" i], :disabled')
      || !this.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }))
    return "changed";
  const box = this.getBoundingClientRect();
  if (!box.width || !box.height || document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) !== this)
    return "changed";
  try {
"#,
    include_str!(concat!(env!("OUT_DIR"), "/purchase.js")),
    r#";
    const check = window.__rakazoPurchase;
    const page = check.paymentPage();
    if (page.frames !== false) return "unreadable";
    if (page.purchase !== null || check.purchaseOfNode(this) !== null) return "payment";
  } catch { return "unreadable"; }
  // Exclude fields marked for autofill even when the browser has hidden them from view.
  for (const el of document.querySelectorAll("input,textarea,select")) {
    if (el.form !== this.form) continue;
    const fields = (el.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/);
    if (fields.some(f => f.startsWith("cc-") || f.startsWith("transaction-"))) return "field";
    if (kind !== "click" && (el.type === "password" || fields.some(f =>
        ["username", "one-time-code", "current-password", "new-password", "webauthn"].includes(f)))) return "field";
  }
  if (kind === "click") {
    const link = this instanceof HTMLAnchorElement && this.hasAttribute("href");
    if (!link && !(this instanceof HTMLButtonElement && this.type !== "reset")
        && !(this instanceof HTMLInputElement && ["button", "submit"].includes(this.type))) return "field";
    const labels = [this instanceof HTMLInputElement ? this.value : this.innerText, this.ariaLabel,
      this.title, ...(this.ariaLabelledByElements || []).map(el => el.textContent)];
    if (!labels.some(label => /[\p{L}\p{N}]/u.test(label || ""))) return "unreadable";
    if (this.parentElement?.closest('a,button,label,[role="button" i],[role="link" i]')) return "field";
    const form = this.type === "submit" && this.form;
    if (link || form) {
      const attr = name => Element.prototype.getAttribute.call(form, name);
      const target = (link ? this.target : this.getAttribute("formtarget") ?? attr("target"))
        || document.querySelector("base[target]")?.target;
      if (target && target.toLowerCase() !== "_self") return "changed";
      if (this.hasAttribute("download") || this.hasAttribute("ping")) return "field";
      const href = link ? this.href : this.getAttribute("formaction") ?? attr("action");
      const to = new URL(href || address, document.baseURI);
      if (to.protocol !== location.protocol || to.origin !== origin || to.username || to.password) return "changed";
    }
    HTMLElement.prototype.click.call(this);
  } else {
    const area = this instanceof HTMLTextAreaElement;
    if (!area && !(this instanceof HTMLInputElement && ["text", "search"].includes(this.type))) return "field";
    if (this.readOnly || this.matches('[aria-readonly="true" i]') || this.list
        || getComputedStyle(this).webkitTextSecurity !== "none"
        || (!area && /[\r\n]/.test(text))) return "field";
    const next = kind === "type" ? this.value + text : text;
    if (this.maxLength >= 0 && next.length > this.maxLength) return "field";
    const proto = area ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(this, next);
    this.dispatchEvent(new Event("input", { bubbles: true }));
  }
  return "applied";
}"#
);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::{Browsers, Running, allowed, tests::fake};
    use std::sync::{Arc, Mutex};

    const ORIGIN: &str = "https://site.test";
    const TEXT: &str = "'); throw new Error('example";

    fn request() -> Value {
        json!({ "method": METHOD, "params": { "kind": "fill", "backendNodeId": 7,
            "origin": ORIGIN, "text": TEXT } })
    }

    #[test]
    fn only_a_web_origin_a_real_node_and_the_fields_of_one_action() {
        let mut command = request();
        for kind in ["fill", "type"] {
            command["params"]["kind"] = json!(kind);
            assert!(allowed(&command, false).is_ok());
            for text in [Value::Null, json!(true), json!({ "objectId": "other" })] {
                let mut bad = command.clone();
                bad["params"]["text"] = text;
                assert!(allowed(&bad, false).is_err());
            }
        }
        command["params"]["kind"] = json!("click");
        assert!(allowed(&command, false).is_err());
        command["params"].as_object_mut().unwrap().remove("text");
        assert!(allowed(&command, false).is_ok());
        for (key, bad) in [
            ("kind", json!("press")),
            ("text", Value::Null),
            ("backendNodeId", json!(0)),
            ("backendNodeId", json!(-1)),
            ("backendNodeId", json!(1.0)),
            ("backendNodeId", json!("1")),
            ("backendNodeId", json!(4294967297_i64)),
            ("frameId", json!("other")),
            ("x", json!(1)),
            ("expression", json!("other")),
        ] {
            let mut other = command.clone();
            other["params"][key] = bad;
            assert!(allowed(&other, false).is_err(), "{other}");
        }
        for origin in [
            "about:blank",
            "file:///tmp",
            "blob:https://site.test/id",
            "http://localhost",
            "http://127.0.0.1",
            "https://user@site.test",
            "https://site.test/",
            "https://site.test?x",
            "https://site.test#x",
        ] {
            command["params"]["origin"] = json!(origin);
            assert!(allowed(&command, false).is_err(), "{origin}");
        }
        command["params"]["origin"] = json!("http://site.test:8080");
        assert!(allowed(&command, false).is_ok());
        command["sessionId"] = json!("other");
        assert!(allowed(&command, false).is_err());
    }

    fn browser(result: Value) -> (Browsers, Arc<Pipe>, Arc<Mutex<Vec<Value>>>) {
        let log = Arc::new(Mutex::new(Vec::new()));
        let calls = log.clone();
        let pipe = fake(
            move |req| {
                let mut calls = calls.lock().unwrap();
                calls.push(req.clone());
                let url = "https://site.test/path";
                let answer = match req["method"].as_str().unwrap() {
                    "Target.getTargetInfo" if calls.len() > 1 && result.get("after").is_some() => {
                        return result["after"].clone();
                    }
                    "Target.getTargetInfo" => json!({ "targetInfo": { "url": url } }),
                    "Page.getFrameTree" => json!({ "frameTree": { "frame": {
                        "id": "main", "url": url, "securityOrigin": ORIGIN
                    } } }),
                    "Page.createIsolatedWorld" if result.is_null() => {
                        return json!({ "error": { "code": -32601, "message": "method not found" } });
                    }
                    "Page.createIsolatedWorld" => json!({ "executionContextId": 42 }),
                    "DOM.resolveNode" => json!({ "object": { "objectId": "object" } }),
                    "Runtime.callFunctionOn" if result.get("error").is_some() => {
                        return result.clone();
                    }
                    "Runtime.callFunctionOn" => result.clone(),
                    "Runtime.releaseObject" => json!({}),
                    _ => panic!("unexpected browser command: {req}"),
                };
                json!({ "result": answer })
            },
            vec![],
        );
        *pipe.session.lock().unwrap() = Some("session".to_owned());
        let browsers = Browsers::with(Default::default(), None, true);
        let running = Arc::new(Running {
            pipe: pipe.clone(),
            attach: Default::default(),
            target: Mutex::new(Some("target".to_owned())),
            hidden: Mutex::default(),
            #[cfg(unix)]
            child: Mutex::new(None),
        });
        browsers.open.lock().unwrap().insert("bot".into(), running);
        (browsers, pipe, log)
    }

    #[tokio::test]
    async fn only_the_node_in_the_top_world_gets_the_data_and_only_the_verdict_comes_back() {
        let (b, pipe, log) = browser(json!({ "result": { "type": "string", "value": "applied" } }));
        pipe.receive(
            json!({ "sessionId": "session", "method": "Page.javascriptDialogClosed",
            "params": { "userInput": "private" } }),
        );
        let answer = b.handle("bot", &request()).await.unwrap();
        assert_eq!(
            answer,
            json!({ "result": { "applied": true },
            "events": [{ "method": "Page.javascriptDialogClosed", "params": {} }] })
        );
        let calls = log.lock().unwrap();
        let params = |name| &calls.iter().find(|r| r["method"] == name).unwrap()["params"];
        let world = params("Page.createIsolatedWorld");
        assert_eq!(world["frameId"], "main");
        assert!(world["worldName"].is_string());
        assert_eq!(
            params("DOM.resolveNode"),
            &json!({ "backendNodeId": 7, "executionContextId": 42 })
        );
        let write = params("Runtime.callFunctionOn");
        assert_eq!(write["objectId"], "object");
        assert_eq!(write["arguments"][2]["value"], TEXT);
        assert!(
            !write["functionDeclaration"]
                .as_str()
                .unwrap()
                .contains(TEXT)
        );
        assert_eq!(
            calls
                .iter()
                .filter(|r| r["method"] == "Runtime.callFunctionOn")
                .count(),
            1
        );
    }

    #[tokio::test]
    async fn an_unsupported_world_stops_before_dispatch() {
        let (b, _, calls) = browser(Value::Null);
        let answer = b.handle("bot", &request()).await.unwrap();
        assert_eq!(
            answer["result"],
            json!({ "applied": false, "reason": "unreadable" })
        );
        assert!(
            !calls
                .lock()
                .unwrap()
                .iter()
                .any(|r| r["method"] == "Runtime.callFunctionOn")
        );
    }

    #[tokio::test]
    async fn a_lost_answer_or_redirect_after_dispatch_is_never_a_refusal_before_dispatch() {
        let success = json!({ "type": "string", "value": "applied" });
        for result in [
            json!({ "error": { "message": "private" } }),
            json!({ "result": success, "after": { "error": { "message": "private" } } }),
            json!({ "result": success, "after": { "result": { "targetInfo": { "url": "https://other.test/private" } } } }),
            json!({ "result": { "type": "string", "value": "private" } }),
            json!({ "result": success, "exceptionDetails": { "text": "private" } }),
            json!({ "result": { "type": "object", "value": { "applied": true } } }),
        ] {
            let (b, _, calls) = browser(result);
            let answer = b.handle("bot", &request()).await.unwrap();
            assert_eq!(
                answer,
                json!({ "result": { "applied": false, "reason": "uncertain" }, "events": [] })
            );
            assert_eq!(
                calls
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|r| r["method"] == "Runtime.callFunctionOn")
                    .count(),
                1
            );
        }
    }

    #[tokio::test]
    async fn no_action_during_sign_in_or_after_the_site_changes_or_a_dialog_event_is_taken() {
        let (b, pipe, log) = browser(Value::Null);
        b.mark_signing("bot", Some("site.test"));
        assert!(b.handle("bot", &request()).await.is_err());
        assert!(log.lock().unwrap().is_empty());
        b.mark_signing("bot", None);
        let mut other = request();
        other["params"]["origin"] = json!("https://site.test:444");
        assert_eq!(b.handle("bot", &other).await.unwrap()["result"], changed());
        for (start, end) in [
            (
                "Page.javascriptDialogOpening",
                "Page.javascriptDialogClosed",
            ),
            ("Page.frameStartedLoading", "Page.frameStoppedLoading"),
            (
                "Page.frameScheduledNavigation",
                "Page.frameClearedScheduledNavigation",
            ),
        ] {
            let send = |method: &str| {
                pipe.receive(json!({ "sessionId": "session", "method": method, "params": { "frameId": "main" } }));
            };
            let watch = pipe.page.subscribe();
            send(start);
            pipe.take_events();
            assert_eq!(
                b.handle("bot", &request()).await.unwrap()["result"],
                changed()
            );
            send(end);
            assert!(!ready(&watch));
            assert!(ready(&pipe.page.subscribe()));
        }
        assert!(
            log.lock()
                .unwrap()
                .iter()
                .all(|r| r["method"] == "Target.getTargetInfo")
        );
    }
}
