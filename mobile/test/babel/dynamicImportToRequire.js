/**
 * Rewrite `import()` into a `require()`-based promise.
 *
 * Jest evaluates the transformed modules as CommonJS, and Node's CommonJS
 * loader has no `import()` unless the VM-modules flag is set. The mobile
 * client imports libsignal lazily on purpose (the library is large and its
 * module body does work), so the import is rewritten rather than removed:
 * the module is still evaluated on first use, exactly as on a device.
 *
 * This plugin only runs in the test environment — the app bundle is built by
 * Metro, which understands `import()` natively.
 */
module.exports = function dynamicImportToRequire({ types: t }) {
  return {
    name: 'dynamic-import-to-require',
    visitor: {
      CallExpression(path) {
        const callee = path.node.callee;
        if (!callee || callee.type !== 'Import') return;

        const [argument] = path.node.arguments;
        if (!t.isStringLiteral(argument)) return;

        path.replaceWith(
          t.callExpression(
            t.memberExpression(
              t.callExpression(
                t.memberExpression(t.identifier('Promise'), t.identifier('resolve')),
                [],
              ),
              t.identifier('then'),
            ),
            [
              t.arrowFunctionExpression(
                [],
                t.callExpression(t.identifier('require'), [argument]),
              ),
            ],
          ),
        );
      },
    },
  };
};
