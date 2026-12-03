# Changelog

## Unreleased

- `insights` warns when convex.json sets `"externalPackages": ["*"]`, with the
  installed size of the packages it makes external and their dependencies
  (`all-packages-external`).
- `insights` suggests trying to bundle packages listed in
  `node.externalPackages` that take more than 5 MB installed with their
  dependencies and don't ship native binaries (`large-external-package`). Both
  give that size in `installedBytes`.
- `insights` no longer suggests adding packages to `node.externalPackages`
  (`external-package-candidate`). An external package counts toward the
  deployment size at its installed size with its dependencies, which is almost
  always more than the code bundling keeps.

## 0.1.1

- The package is no longer marked as alpha.
- For devDependencies imported by application code, `dev-dependency-bundled`
  insights list the importing files in `items[].importedBy`.
- `insights` only suggests adding packages to `node.externalPackages` that are
  listed in your package.json. When a large package comes in through another
  dependency, it suggests that dependency instead.

## 0.1.0

- Initial release. Run `npx @convex-dev/bundle-analyzer summary` from the root
  of a Convex project to see an overview of its bundle. Other commands:
  `insights`, `components`, `packages`, `files`, `modules`, and `explore`. Every
  command except `explore` takes `--json`.
