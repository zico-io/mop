// node --test has no JSON reporter, so this one writes the report shape Jest and Vitest share. It runs inside the
// repo's own Node process, which cannot load mop's modules, so it travels as a data: URL.
const SOURCE = `
import path from "node:path";

export default async function* (events) {
  const files = new Map();
  const resultOf = (file) => {
    if (!files.has(file)) files.set(file, { name: file, status: "passed", message: "", assertionResults: [] });
    return files.get(file);
  };
  for await (const { type, data } of events) {
    if (!data.file) continue;
    const result = resultOf(data.file);
    if (type === "test:stderr" || type === "test:diagnostic") result.message += data.message + "\\n";
    if (type !== "test:pass" && type !== "test:fail") continue;
    const error = data.details?.error;
    if (type === "test:fail") result.status = "failed";
    const isFile = path.resolve(data.name) === data.file;
    if (isFile || data.details?.type === "suite" || error?.failureType === "subtestsFailed") continue;
    const cause = error?.cause?.message ?? error?.cause ?? error?.message;
    result.assertionResults.push({
      title: data.name,
      status: type === "test:pass" ? "passed" : "failed",
      location: { line: data.line },
      failureMessages: error ? [String(cause)] : [],
    });
  }
  yield JSON.stringify({ testResults: [...files.values()] });
}
`;

export const NODE_TEST_REPORTER = `data:text/javascript,${encodeURIComponent(SOURCE)}`;
