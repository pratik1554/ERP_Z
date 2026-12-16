const domains = ['finance', 'inventory', 'procurement', 'sales'];

const crossDomainRules = domains.flatMap((domain) =>
  domains
    .filter((other) => other !== domain)
    .map((other) => ({
      name: `no-${domain}-to-${other}`,
      severity: 'error',
      from: { path: `^modules/${domain}/` },
      to: { path: `^modules/${other}/` },
    })),
);

module.exports = {
  forbidden: [
    {
      name: 'no-circular-dependencies',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-app-dependencies-from-libraries',
      severity: 'error',
      from: { path: '^(packages|modules)/' },
      to: { path: '^apps/' },
    },
    {
      name: 'no-module-dependencies-from-shared-packages',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^modules/' },
    },
    ...crossDomainRules,
  ],
  options: {
    includeOnly: { path: '^(apps|modules|packages)/.*\\.(ts|tsx)$' },
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
  },
};
