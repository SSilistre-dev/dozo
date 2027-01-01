// @vitest-environment jsdom
import { fetchFresh } from "@rakazo/core/query";
import { deferred } from "@rakazo/core/test-async";
import { tokensForAppearance } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SignIn from "../app/sign-in";
import type * as Endpoint from "./api/endpoint";
import { errorText } from "./api/user-error";
import {
  passwordResetCapabilities,
  sendSignInCode,
  signIn,
  signInWithCode,
  signUp,
} from "./auth/api-auth";
import { confirmUnsentSendLoss } from "./thread/send/unsent-send-warning";

// Runs on the branded tree (`make qa`). A server with a mail provider opens no session at sign-up:
// the screen answers with "Check your email" and does not go into the app.

const route = vi.hoisted(() => ({ mode: "up" as string | undefined }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const server = vi.hoisted(() => ({ base: "https://one.example.invalid", refocus: () => {} }));

vi.mock("expo-router", () => ({
  Redirect: () => null,
  useRouter: () => router,
  useLocalSearchParams: () => route,
  useFocusEffect: (effect: () => void) => {
    server.refocus = effect;
  },
}));
vi.mock("react-native", () => {
  // A view styled `display: "none"` draws nothing, as on the device.
  const Container = ({
    children,
    style,
  }: {
    children?: ReactNode;
    style?: { display?: string };
  }) => (style?.display === "none" ? null : <div>{children}</div>);
  return {
    Platform: { OS: "ios" },
    Keyboard: { dismiss: vi.fn() },
    AccessibilityInfo: { announceForAccessibility: vi.fn() },
    KeyboardAvoidingView: Container,
    TouchableWithoutFeedback: Container,
    ActivityIndicator: () => <div role="progressbar" />,
    View: Container,
    ScrollView: Container,
    Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    TextInput: ({
      accessibilityLabel,
      placeholder,
      secureTextEntry,
      value,
      onChangeText,
      onSubmitEditing,
    }: {
      accessibilityLabel?: string;
      placeholder?: string;
      secureTextEntry?: boolean;
      value?: string;
      onChangeText?: (value: string) => void;
      onSubmitEditing?: () => void;
    }) => (
      <input
        aria-label={accessibilityLabel ?? placeholder}
        type={secureTextEntry ? "password" : "text"}
        value={value}
        onChange={(event) => onChangeText?.(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onSubmitEditing?.();
        }}
      />
    ),
    Pressable: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
      <button type="button" onClick={onPress}>
        {children}
      </button>
    ),
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    prominence = "primary",
    onPress,
  }: {
    label: string;
    prominence?: string;
    onPress?: () => void;
  }) => (
    <button type="button" data-prominence={prominence} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../components/settings/social-sign-in-buttons", () => ({
  SocialSignInButtons: () => null,
}));
vi.mock("./native/native", () => ({ useMobileTokens: () => tokensForAppearance("dark") }));
vi.mock("../components/dozo-keyboard-scroll", () => ({
  DozoKeyboardAside: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../components/dozo-auth-mark", () => ({
  DozoAuthMark: () => <div data-testid="dozo-mark" />,
  DozoAuthBackdrop: ({ children }: { children: ReactNode }) => children,
  DozoPasswordToggleSlot: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("react-native-svg", () => ({ default: () => null, Path: () => null }));
vi.mock("./api/api-server", () => ({}));
vi.mock("./api/server-headers", () => ({ serverHeaders: () => ({}) }));
const noParkedAccounts: never[] = [];
vi.mock("./api/server-sessions", () => ({
  parkedAccounts: () => noParkedAccounts,
  subscribeParkedAccounts: () => () => undefined,
}));
vi.mock("./api/api-live", () => ({}));
vi.mock("./api/api", () => ({ currentApiBase: () => server.base }));
// The screen asks the server who just signed in through the shared query client.
vi.mock("@rakazo/core/query", () => ({ fetchFresh: vi.fn() }));
vi.mock("./query/query", () => ({ queryClient: {}, rpcQuery: vi.fn(() => ({})) }));
vi.mock("./api/endpoint", async (importOriginal) => ({
  ...(await importOriginal<typeof Endpoint>()),
  displayApiHost: () => "one.example.invalid",
  usesCustomApiBase: () => false,
}));
vi.mock("./api/session", () => ({ settledSessionToken: vi.fn().mockResolvedValue(null) }));
vi.mock("./auth/api-auth", () => ({
  passwordResetCapabilities: vi.fn(),
  requestPasswordReset: vi.fn(),
  sendSignInCode: vi.fn(),
  signIn: vi.fn(),
  signInWithCode: vi.fn(),
  signUp: vi.fn(),
}));
vi.mock("./composer/incoming-share", () => ({ hasIncomingShare: () => false }));
vi.mock("./auth/sso", () => ({ continueWithSso: vi.fn() }));
vi.mock("./auth/passkey", () => ({
  passkeySignInAvailable: vi.fn().mockResolvedValue(false),
  signInWithPasskey: vi.fn(),
}));
vi.mock("./thread/send/unsent-send-warning", () => ({ confirmUnsentSendLoss: vi.fn() }));
vi.mock("./api/user-error", () => ({ credentialIssueText: vi.fn(), errorText: vi.fn() }));
vi.mock("./dozo-relay-fetch", () => ({
  isRelayGone: () => false,
  relayApprovalCodeOf: async () => null,
  subscribeRelayState: () => () => {},
}));
vi.mock("./dozo-relay-sign-in", () => ({
  askComputerForSignIn: async () => "sign-in-on-computer",
}));
vi.mock("./platform/app-foreground", () => ({ useAppForeground: () => true }));

const capabilities = {
  passwordAuth: true,
  passwordReset: true,
  resetUrl: "https://one.example.invalid/reset",
  sso: null,
} as Awaited<ReturnType<typeof passwordResetCapabilities>>;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  route.mode = "up";
  server.base = "https://one.example.invalid";
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(passwordResetCapabilities).mockResolvedValue(capabilities);
  vi.mocked(confirmUnsentSendLoss).mockResolvedValue(true);
  vi.mocked(fetchFresh).mockResolvedValue({ needsSignupSurvey: false });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const text = () => host.textContent?.replace(/\s+/g, " ") ?? "";
const input = (label: string) =>
  host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
async function type(field: HTMLInputElement | null, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function signUpWith(result: { verificationRequired: boolean }) {
  vi.mocked(signUp).mockResolvedValue(result);
  await act(async () => root.render(<SignIn />));
  await type(input("Name"), "Ada");
  await type(input("Email"), " ada@example.test ");
  await type(input("Password"), "example-password-12");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[data-prominence="primary"]')?.click(),
  );
}

it("a sign-up that needs the mailbox shows Check your email and does not enter the app", async () => {
  await signUpWith({ verificationRequired: true });
  expect(signUp).toHaveBeenCalledExactlyOnceWith("ada@example.test", "example-password-12", "Ada");
  expect(text()).toContain("Check your email");
  expect(button("Back to sign in")).toBeDefined();
  expect(router.replace).not.toHaveBeenCalled();
  expect(fetchFresh).not.toHaveBeenCalled();
  expect(host.querySelector("input")).toBeNull();
});

it("its way back goes to sign-in", async () => {
  await signUpWith({ verificationRequired: true });
  await act(async () => button("Back to sign in")?.click());
  expect(text()).toContain("Sign in to Dozo");
  expect(text()).not.toContain("Check your email");
});

it("a sign-up that opened a session goes on into the app", async () => {
  await signUpWith({ verificationRequired: false });
  expect(router.replace).toHaveBeenCalledWith("/");
  expect(text()).not.toContain("Check your email");
});

// A server that can email a code asks for the code first.
const codeServer = { ...capabilities, emailCode: true } as typeof capabilities;
const primary = () => host.querySelector<HTMLButtonElement>('button[data-prominence="primary"]');
const failure = (status: number, code: string) =>
  Object.assign(new Error("refused"), { status, code });

it("a code server's sign-up has no password field and sends a code, never a password sign-up", async () => {
  vi.mocked(passwordResetCapabilities).mockResolvedValue(codeServer);
  await act(async () => root.render(<SignIn />));
  expect(input("Password")).toBeNull();
  await type(input("Name"), "Ada");
  await type(input("Email"), "ada@example.test");
  await act(async () => primary()?.click());
  expect(sendSignInCode).toHaveBeenCalledExactlyOnceWith("ada@example.test");
  expect(signUp).not.toHaveBeenCalled();
  expect(input("Code")).not.toBeNull();
  expect(host.querySelector('[data-testid="dozo-mark"]')).not.toBeNull();
  const code = input("Code")!;
  await type(code, "12345");
  await act(async () => button("Continue")!.click());
  await act(async () => {
    code.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(signInWithCode).not.toHaveBeenCalled();
  expect(sendSignInCode).toHaveBeenCalledTimes(1);
  await type(code, "123456");
  expect(signInWithCode).toHaveBeenCalledExactlyOnceWith("ada@example.test", "123456", "Ada");
});

it("sign-in shows the password only after Use a password instead", async () => {
  route.mode = "in";
  vi.mocked(passwordResetCapabilities).mockResolvedValue(codeServer);
  await act(async () => root.render(<SignIn />));
  expect(input("Password")).toBeNull();
  await act(async () => button("Use a password instead")?.click());
  expect(input("Password")).not.toBeNull();
  expect(button("Use a password instead")).toBeUndefined();
});

it("a password sign-in refused as unverified moves to the code step with a code sent", async () => {
  route.mode = "in";
  vi.mocked(passwordResetCapabilities).mockResolvedValue(codeServer);
  vi.mocked(signIn).mockRejectedValue(failure(403, "EMAIL_NOT_VERIFIED"));
  await act(async () => root.render(<SignIn />));
  await act(async () => button("Use a password instead")?.click());
  await type(input("Email"), "ada@example.test");
  await type(input("Password"), "example-password-12");
  await act(async () => primary()?.click());
  expect(sendSignInCode).toHaveBeenCalledExactlyOnceWith("ada@example.test");
  expect(input("Code")).not.toBeNull();
});

it("a wrong password shows the error and sends no code", async () => {
  route.mode = "in";
  vi.mocked(passwordResetCapabilities).mockResolvedValue(codeServer);
  vi.mocked(signIn).mockRejectedValue(failure(401, "INVALID_EMAIL_OR_PASSWORD"));
  await act(async () => root.render(<SignIn />));
  await act(async () => button("Use a password instead")?.click());
  await type(input("Email"), "ada@example.test");
  await type(input("Password"), "example-password-12");
  await act(async () => primary()?.click());
  expect(sendSignInCode).not.toHaveBeenCalled();
  expect(input("Code")).toBeNull();
});

it("a server without codes keeps the password sign-up", async () => {
  await act(async () => root.render(<SignIn />));
  expect(input("Password")).not.toBeNull();
  expect(button("Use a password instead")).toBeUndefined();
});

it("keeps a draft on refocus but drops the credentials and error on a server change", async () => {
  vi.mocked(signUp).mockRejectedValueOnce(new Error("refused"));
  vi.mocked(errorText).mockReturnValueOnce("Old server refused the address");
  await act(async () => root.render(<SignIn />));
  await type(input("Name"), "Ada");
  await type(input("Email"), "ada@example.test");
  await type(input("Password"), "example-password-12");
  await act(async () => primary()?.click());
  await act(async () => server.refocus());
  expect(input("Password")?.value).toBe("example-password-12");
  expect(text()).toContain("Old server refused the address");

  server.base = "https://two.example.invalid";
  await act(async () => server.refocus());
  expect(input("Name")?.value).toBe("");
  expect(input("Email")?.value).toBe("");
  expect(input("Password")?.value).toBe("");
  expect(input("Password")?.type).toBe("password");
  expect(text()).not.toContain("Old server refused the address");
  expect(signUp).toHaveBeenCalledTimes(1);
  server.base = "https://one.example.invalid";
  await act(async () => server.refocus());
  expect(input("Password")?.value).toBe("");
});

async function pendingSignup() {
  const confirmation = deferred<boolean>();
  vi.mocked(confirmUnsentSendLoss).mockReturnValueOnce(confirmation.promise);
  await act(async () => root.render(<SignIn />));
  await type(input("Email"), "ada@example.test");
  await type(input("Password"), "example-password-12");
  await act(async () => primary()?.click());
  expect(confirmUnsentSendLoss).toHaveBeenCalledWith("sign-in");
  return confirmation;
}

it("never submits the previous server's credentials after a delayed confirmation", async () => {
  const confirmation = await pendingSignup();
  // The endpoint can change before the sign-in screen regains focus.
  server.base = "https://two.example.invalid";
  await act(async () => confirmation.resolve(true));
  await act(async () => server.refocus());
  expect(input("Email")?.value).toBe("");
  expect(signUp).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
});

it("cancels an outstanding confirmation even after returning to the same server", async () => {
  const confirmation = await pendingSignup();
  server.base = "https://two.example.invalid";
  await act(async () => server.refocus());
  server.base = "https://one.example.invalid";
  await act(async () => server.refocus());
  await type(input("Email"), "new@example.test");
  await act(async () => confirmation.resolve(true));
  expect(input("Email")?.value).toBe("new@example.test");
  expect(signUp).not.toHaveBeenCalled();
});

it("ignores an account lookup that finishes after the server changes", async () => {
  const account = deferred<{ needsSignupSurvey: boolean }>();
  vi.mocked(fetchFresh).mockReturnValueOnce(account.promise);
  await signUpWith({ verificationRequired: false });
  expect(fetchFresh).toHaveBeenCalledTimes(1);
  server.base = "https://two.example.invalid";
  await act(async () => server.refocus());
  await act(async () => account.resolve({ needsSignupSurvey: true }));
  expect(input("Email")?.value).toBe("");
  expect(router.replace).not.toHaveBeenCalled();
});

it("a sign-in refused as unverified after the server changed sends no code to the new server", async () => {
  route.mode = "in";
  server.base = "https://one.example.invalid";
  vi.mocked(passwordResetCapabilities).mockResolvedValue(codeServer);
  const refused = deferred<never>();
  vi.mocked(signIn).mockReturnValue(refused.promise);
  await act(async () => root.render(<SignIn />));
  await act(async () => button("Use a password instead")?.click());
  await type(input("Email"), "ada@example.test");
  await type(input("Password"), "example-password-12");
  await act(async () => primary()?.click());
  server.base = "https://two.example.invalid";
  await act(async () => server.refocus());
  await act(async () => refused.reject(failure(403, "EMAIL_NOT_VERIFIED")));
  expect(sendSignInCode).not.toHaveBeenCalled();
  expect(input("Code")).toBeNull();
  server.base = "https://one.example.invalid";
});

it("going between sign-in and sign-up puts the code form back", async () => {
  route.mode = "in";
  vi.mocked(passwordResetCapabilities).mockResolvedValue(codeServer);
  await act(async () => root.render(<SignIn />));
  await act(async () => button("Use a password instead")?.click());
  expect(input("Password")).not.toBeNull();
  await act(async () => button("Sign up")?.click());
  await act(async () => button("Sign in")?.click());
  expect(input("Password")).toBeNull();
  expect(button("Use a password instead")).toBeDefined();
});
