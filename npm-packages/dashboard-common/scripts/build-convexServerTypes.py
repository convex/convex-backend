import json
import os
import re

RELATIVE_PATH_TO_TYPES = "../../convex/dist/esm-types"

RELATIVE_PATH_TO_OUTPUT_FILE = "../src/lib/generated/convexServerTypes.json"

RELATIVE_PATH_TO_TYPESCRIPT_LIB = "../node_modules/typescript/lib"

RELATIVE_PATH_TO_LIB_OUTPUT_FILE = "../src/lib/generated/typescriptLibFiles.json"

# The default lib for the custom query editor's `ESNext` target. The editor's
# in-browser TypeScript environment loads it and every lib it references.
ROOT_TYPESCRIPT_LIB = "esnext.full"

# The entrypoints and helpers from `convex` NPM package used in Convex server functions
SERVER_ENTRYPOINTS = ["server", "values", "type_utils.d.ts"]

# For VS Code
PATH_PREFIX = "file:///convex/"


def main():
    this_directory = os.path.dirname(os.path.abspath(__file__))
    convex_build_directory = os.path.join(this_directory, RELATIVE_PATH_TO_TYPES)

    result = {}
    for entry_point in SERVER_ENTRYPOINTS:
        result.update(build_entrypoint(convex_build_directory, entry_point))

    write_json(os.path.join(this_directory, RELATIVE_PATH_TO_OUTPUT_FILE), result)
    write_json(
        os.path.join(this_directory, RELATIVE_PATH_TO_LIB_OUTPUT_FILE),
        typescript_lib_files(
            os.path.join(this_directory, RELATIVE_PATH_TO_TYPESCRIPT_LIB)
        ),
    )


def write_json(output_path, data):
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    with open(output_path, "w", encoding="utf-8") as json_file:
        json.dump(data, json_file, indent=2, ensure_ascii=False)
        json_file.write("\n")


def typescript_lib_files(lib_directory):
    files = {}
    pending = [ROOT_TYPESCRIPT_LIB]
    while pending:
        name = pending.pop()
        file_name = f"lib.{name}.d.ts"
        if f"/{file_name}" in files:
            continue
        with open(os.path.join(lib_directory, file_name), "r", encoding="utf-8") as f:
            code = f.read()
        files[f"/{file_name}"] = code
        pending.extend(re.findall(r'/// <reference lib="([^"]+)"', code))
    return files


def build_entrypoint(convex_build_directory, entry_point):
    return find_dts_files(
        os.path.join(convex_build_directory, entry_point), convex_build_directory
    )


def find_dts_files(path, base_path):
    dts_files = {}
    if os.path.isdir(path):
        for item in os.listdir(path):
            item_path = os.path.join(path, item)
            dts_files.update(find_dts_files(item_path, base_path))
    elif path.endswith(".d.ts"):
        relative_path = os.path.relpath(path, base_path)
        with open(path, "r", encoding="utf-8") as file:
            dts_files[PATH_PREFIX + relative_path] = strip_source_map_suffix(
                file.read()
            )
    return dts_files


def strip_source_map_suffix(code):
    return code.rsplit("//# sourceMappingURL", 1)[0]


if __name__ == "__main__":
    main()
