import type { RpcClient } from "./rpc";

/**
 * The space client under a name of its own: a hook that returns it (useComposerActions) has a type
 * the compiler can write down by name instead of spelling out every procedure (TS7056).
 */
export interface DozoRpcClient extends RpcClient {}
