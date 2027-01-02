import { createContext, ReactNode, useContext, useMemo } from "react";
import { useRouter } from "next/router";
import { Module } from "system-udfs/convex/_system/frontend/common";
import { createGlobalState } from "react-use";
import {
  functionIdentifierValue,
  generateFileTreeAllNents,
  processAnalyzedModuleFunction,
  ROOT_PATH,
} from "@common/lib/functions/generateFileTree";
import { ModuleFunction } from "@common/lib/functions/types";
import { useListModulesAllNents } from "@common/lib/functions/useListModules";
import { ComponentId, Nent, useNents } from "@common/lib/useNents";
import { DeploymentInfoContext } from "@common/lib/deploymentContext";

const FunctionsContext = createContext<
  Map<ComponentId, Map<string, Module>> | undefined
>(undefined);

function useFunctions() {
  const modules = useContext(FunctionsContext);
  if (!modules) {
    throw new Error("Functions aren't loaded. Render inside WaitForFunctions.");
  }
  return modules;
}

// Duplicated from convex/server
export const ROUTABLE_HTTP_METHODS = [
  "GET",
  "POST",
  "PUT",
  "DELETE",
  "OPTIONS",
  "PATCH",
] as const;

export function displayNameToIdentifier(path: string) {
  // HTTP actions are special-cased top-level functions
  for (const method of ROUTABLE_HTTP_METHODS) {
    if (path.startsWith(`${method} `)) {
      let route = path.substring(method.length + 1);
      try {
        const url = new URL(route);
        route = url.pathname + url.search + url.hash;
      } catch {
        // Not a valid URL, keep route as is
      }
      return `${method} ${route}`;
    }
  }

  let filePath = "";
  let exportName: string = "default";

  if (path.includes(":")) {
    [filePath, exportName] = path.split(":");
  } else {
    filePath = path;
  }
  if (!filePath.endsWith(".js")) {
    filePath = `${filePath}.js`;
  }

  return `${filePath}:${exportName}`;
}

export const useFunctionSearchTerm = createGlobalState("");

type ModuleFunctionsIndex = {
  functions: ModuleFunction[];
  // Keyed by `itemIdentifier`.
  byItemIdentifier: Map<string, ModuleFunction>;
};

const ModuleFunctionsContext = createContext<ModuleFunctionsIndex | undefined>(
  undefined,
);

function useModuleFunctionsIndex() {
  const index = useContext(ModuleFunctionsContext);
  if (!index) {
    throw new Error("Functions aren't loaded. Render inside WaitForFunctions.");
  }
  return index;
}

// Every row of the functions sidebar reads the flat function list, so it is
// built here once rather than in each row, which cost (rows × functions) memory
// and crashed the tab on deployments with thousands of functions.
function FunctionsProvider({ children }: { children: ReactNode }) {
  const modules = useListModulesAllNents();
  const { nents } = useNents();
  const index = useMemo(
    () =>
      modules && nents ? buildModuleFunctionsIndex(modules, nents) : undefined,
    [modules, nents],
  );

  return (
    <FunctionsContext.Provider value={index && modules}>
      <ModuleFunctionsContext.Provider value={index}>
        {children}
      </ModuleFunctionsContext.Provider>
    </FunctionsContext.Provider>
  );
}

export { FunctionsProvider };

function buildModuleFunctionsIndex(
  modules: Map<ComponentId, Map<string, Module>>,
  nents: Nent[],
): ModuleFunctionsIndex {
  const functions = modulesToModuleFunctions(modules, nents);
  const byItemIdentifier = new Map<string, ModuleFunction>();
  for (const f of functions) {
    const key = itemIdentifier(f);
    if (!byItemIdentifier.has(key)) {
      byItemIdentifier.set(key, f);
    }
  }
  return { functions, byItemIdentifier };
}

// Returns the currently open function, or null if none is open
// The currently open function refers to the function that is currently being viewed
// on the functions page
export function useCurrentOpenFunction() {
  const router = useRouter();
  const { functions: moduleFunctions, byItemIdentifier } =
    useModuleFunctionsIndex();
  const { selectedNent, nents } = useNents();

  const selectedModule = useMemo(() => {
    if (!router.query.function) {
      return null;
    }

    const functionIdentifier = displayNameToIdentifier(
      router.query.function as string,
    );
    let componentId = selectedNent?.id ?? null;
    let componentPath =
      componentId === null
        ? undefined
        : nents?.find((n) => n.id === componentId)?.path;
    if (router.query.componentPath) {
      componentPath = router.query.componentPath as string;
      componentId = nents?.find((n) => n.path === componentPath)?.id ?? null;
    }

    const selectedFunctionIdentifier = functionIdentifierValue(
      functionIdentifier,
      componentPath,
      componentId || undefined,
    );

    const currentOpenFunction = byItemIdentifier.get(
      selectedFunctionIdentifier,
    );

    if (
      router.query.function &&
      moduleFunctions.length > 0 &&
      !currentOpenFunction
    ) {
      delete router.query.function;
      void router.replace({ query: router.query }, undefined, {
        shallow: true,
      });
      return null;
    }

    return currentOpenFunction;
  }, [router, selectedNent?.id, nents, moduleFunctions, byItemIdentifier]);

  return selectedModule;
}

export function useAreFunctionsLoaded() {
  return useContext(ModuleFunctionsContext) !== undefined;
}

export function useModuleFunctions(): ModuleFunction[] {
  return useContext(ModuleFunctionsContext)?.functions ?? [];
}

// Exported for testing only
export function modulesToModuleFunctions(
  modules: Map<ComponentId | null, Map<string, Module>>,
  nents: Nent[],
) {
  const moduleFunctions: ModuleFunction[] = [];
  for (const [componentId, componentModules] of modules.entries()) {
    const componentPath = nents.find((n) => n.id === componentId)?.path ?? null;
    for (const [filePath, { functions }] of componentModules.entries()) {
      for (const moduleFunction of functions) {
        moduleFunctions.push(
          processAnalyzedModuleFunction(
            moduleFunction,
            filePath,
            componentId,
            componentPath,
          ),
        );
      }
    }
  }
  return moduleFunctions;
}

// Returns a tree of functions within the current component.
export function useRootEntries() {
  const modules = useFunctions();
  const [searchTerm] = useFunctionSearchTerm();
  const { selectedNent, nents } = useNents();
  const { captureMessage } = useContext(DeploymentInfoContext);

  const rootEntries = useMemo(() => {
    if (!nents) {
      captureMessage("Root entries called before nents were loaded", "error");
      return [];
    }

    const filteredFileTreeMapAllNents = generateFileTreeAllNents(
      modules,
      nents,
      searchTerm,
    );

    const filteredFileTreeMap = new Map(
      Array.from(filteredFileTreeMapAllNents.entries()).filter(([, value]) =>
        selectedNent
          ? selectedNent.id === value.componentId
          : !value.componentId,
      ),
    );

    const rootDirectory = Array.from(filteredFileTreeMap.values()).find(
      (value) => value.identifier === ROOT_PATH,
    );

    if (rootDirectory && rootDirectory.type !== "folder") {
      captureMessage("Root directory is not a folder", "error");
      return [];
    }

    return rootDirectory?.children ?? [];
  }, [captureMessage, modules, nents, searchTerm, selectedNent]);
  return rootEntries;
}

export function itemIdentifier(item: ModuleFunction) {
  return functionIdentifierValue(
    item.identifier,
    item.componentPath ?? undefined,
    item.componentId ?? undefined,
  );
}
