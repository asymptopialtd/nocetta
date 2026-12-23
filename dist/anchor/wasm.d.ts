import { Language, Parser, type Node } from "web-tree-sitter";
export declare function initWasmRuntime(): Promise<void>;
/**
 * Load a grammar wasm under the shared runtime and validate it against a
 * parser before handing it back, so a bad load surfaces at startup with the
 * grammar's name instead of mid-parse.
 */
export declare function loadWasmLanguage(packagePath: string): Promise<Language>;
/**
 * Parse `source`, hand the root node to `read`, and free the tree. A tree lives
 * in the wasm heap, which the JS garbage collector never reclaims: without the
 * `delete()`, every parse leaks until the heap hits its 2 GB cap and the runtime
 * aborts for good. `read` must return plain data, never a `Node` — nodes are
 * dangling once the tree is freed. Null when the parser yields no tree.
 */
export declare function withTree<T>(parser: Parser, source: string, read: (root: Node) => T): T | null;
