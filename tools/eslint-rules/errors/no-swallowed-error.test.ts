import { noSwallowedErrorRule } from "./no-swallowed-error.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-swallowed-error", noSwallowedErrorRule, {
  valid: [
    "try { work(); } catch (err: unknown) { throw err; }",
    'try { work(); } catch (err: unknown) { throw new Error("failed", { cause: err }); }',
    "try { work(); } catch { throw new Error('failed'); }",
    "try { work(); } catch (err: unknown) { if (isEnoent(err)) { return null; } throw err; }",
    "try { work(); } catch (err: unknown) { return { ok: false, reason: String(err) }; }",
    "try { work(); } catch (err: unknown) { reportError(err); }",
    "run().catch((err: unknown) => { process.stderr.write(String(err)); process.exitCode = 1; });",
    "run().catch((err: unknown) => { throw new Error('boom', { cause: err }); });",
    "run().catch((err: unknown) => ({ ok: false, error: err }));",
    "run().catch((err: unknown) => Promise.reject(err));",
    "run().catch(handleFatalError);",
    "run().then((v) => v, (err: unknown) => ({ ok: false, error: err }));",
    "run().then((v) => v);",
  ],
  invalid: [
    {
      code: "try { work(); } catch {}",
      errors: [{ messageId: "emptyCatch" }],
    },
    {
      code: "try { work(); } catch (e) { /* 忽略 */ }",
      errors: [{ messageId: "emptyCatch" }],
    },
    {
      code: "try { work(); } catch { // 暂时忽略\n}",
      errors: [{ messageId: "emptyCatch" }],
    },
    {
      code: "try { work(); } catch (e) { void e; }",
      errors: [{ messageId: "noopCatch" }],
    },
    {
      code: "try { work(); } catch (e) { e; }",
      errors: [{ messageId: "noopCatch" }],
    },
    {
      code: "for (const x of xs) { try { work(x); } catch { continue; } }",
      errors: [{ messageId: "noopCatch" }],
    },
    {
      code: "try { work(); } catch { return null; }",
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: "try { work(); } catch { return false; }",
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: "try { work(); } catch (e) { void e; return undefined; }",
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: 'try { work(); } catch (e) { console.error(e); return ""; }',
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: "try { work(); } catch (e) { return []; }",
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: "try { work(); } catch (e) { return {}; }",
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: "try { work(); } catch (e) { console.error(e); }",
      errors: [{ messageId: "consoleOnlyCatch" }],
    },
    {
      code: "try { work(); } catch (e) { return { ok: false }; }",
      errors: [{ messageId: "discardedError" }],
    },
    {
      code: "try { work(); } catch { return { ok: false }; }",
      errors: [{ messageId: "discardedError" }],
    },
    {
      code: "run().catch();",
      errors: [{ messageId: "emptyCatchCallback" }],
    },
    {
      code: "run().catch(() => {});",
      errors: [{ messageId: "emptyCatchCallback" }],
    },
    {
      code: "run().catch((e) => { /* 忽略 */ });",
      errors: [{ messageId: "emptyCatchCallback" }],
    },
    {
      code: "run().catch((e) => { void e; });",
      errors: [{ messageId: "noopCatch" }],
    },
    {
      code: "run().catch(() => null);",
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: "run().catch(() => undefined);",
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: "run().catch((e) => void e);",
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: "run().catch(() => Promise.resolve(null));",
      errors: [{ messageId: "swallowReturn" }],
    },
    {
      code: "run().catch((e) => { console.warn(e); });",
      errors: [{ messageId: "consoleOnlyCatch" }],
    },
    {
      code: "run().catch(Boolean);",
      errors: [{ messageId: "swallowCallbackArg" }],
    },
    {
      code: "run().catch(Function.prototype);",
      errors: [{ messageId: "swallowCallbackArg" }],
    },
    {
      code: "run().then((v) => v, () => {});",
      errors: [{ messageId: "emptyCatchCallback" }],
    },
    {
      code: "run().then((v) => v, () => null);",
      errors: [{ messageId: "swallowReturn" }],
    },
  ],
});
