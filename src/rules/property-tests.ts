import type { ESLint, Rule } from "eslint";

const RULE = "assertions-in-tests";
const PROPERTY_ASSERTION = /\bfc\.(?:assert|check)\(/;

// sonarjs has no option for extra assertion functions, so a test that asserts through fast-check is filtered here.
export const allowPropertyAssertions = (plugin: ESLint.Plugin): ESLint.Plugin => {
  const rule = plugin.rules?.[RULE];
  if (!rule) return plugin;
  const create = (context: Rule.RuleContext): Rule.RuleListener => {
    const report = (descriptor: Rule.ReportDescriptor) => {
      const reported = "node" in descriptor ? (descriptor.node as Rule.Node) : undefined;
      const call = reported?.parent?.type === "CallExpression" ? reported.parent : reported;
      if (!call || !PROPERTY_ASSERTION.test(context.sourceCode.getText(call))) context.report(descriptor);
    };
    return rule.create(Object.create(context, { report: { value: report } }) as Rule.RuleContext);
  };
  return { ...plugin, rules: { ...plugin.rules, [RULE]: { ...rule, create } } };
};
