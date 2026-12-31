"""Describe the installed venv in the disposable Linux compatibility job."""

from collections import defaultdict, deque
from hashlib import file_digest
from importlib import metadata
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import sysconfig
from urllib.parse import unquote

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name as norm
from packaging.version import Version


def resolve(root, installed):
    """Traverse installed metadata only. Revisit a package for a newly requested extra."""
    work = deque([(norm(root), "")])
    seen, problems, edges = set(), set(), set()
    while work:
        name, extra = work.popleft()
        if (name, extra) in seen:
            continue
        seen.add((name, extra))
        if name not in installed:
            problems.add(f"not installed: {name}")
            continue
        package = installed[name]
        for spec in package["requires"]:
            dep = Requirement(spec)
            if dep.marker and not dep.marker.evaluate({"extra": extra}):
                continue
            key = norm(dep.name)
            edges.add((name, key))
            if key in installed and not dep.specifier.contains(
                installed[key]["version"], prereleases=True
            ):
                problems.add(
                    f"{name} wants {key}{dep.specifier}, saw {installed[key]['version']}"
                )
            work.append((key, ""))
            work.extend((key, e) for e in sorted(dep.extras))
    names = {n for n, _ in seen if n in installed}
    return sorted(names), sorted(edges), sorted(problems)


def native(path):
    return bool(re.search(r"\.(?:so(?:\..+)?|dylib|dll|pyd)$", path.name, re.I))


def elf_dependencies(path):
    # Inspect headers without loading any shared object. Names alone do not prove versions.
    proc = subprocess.run(
        ["readelf", "-dW", path],
        capture_output=True,
        text=True,
        env={**os.environ, "LC_ALL": "C"},
        timeout=20,
    )
    if proc.returncode:
        return None
    return sorted(set(re.findall(r"\(NEEDED\).*?\[(.+?)\]", proc.stdout)))


def snapshot(site):
    packages = {}
    owners = defaultdict(set)
    for dist in metadata.distributions(path=[str(site)]):
        name = norm(dist.name)
        if name in packages:
            raise ValueError(f"duplicate installed name {name}")
        direct = json.loads(dist.read_text("direct_url.json") or "{}")
        packages[name] = dict(
            version=dist.version,
            requires=sorted(dist.requires or []),
            editable=direct.get("dir_info", {}).get("editable", False),
        )
        for part in dist.files or ():
            if native(part):
                owners[Path(dist.locate_file(part))].add(name)
    binaries = {}
    embedded = []
    for path in site.rglob("*"):
        if not path.is_file() or not (
            native(path)
            or re.search(
                r"(?:^|[._-])(?:cdx|bom|sbom|spdx)(?:[._-]|$)", path.name, re.I
            )
        ):
            continue
        key = path.relative_to(site).as_posix()
        if not path.resolve().is_relative_to(site):
            raise ValueError(f"file outside the scan root: {key}")
        if not native(path):
            embedded.append(key)
            continue
        with path.open("rb") as stream:
            digest = file_digest(stream, "sha256").hexdigest()
        binaries[key] = dict(
            owners=sorted(owners[path]), sha256=digest, needed=elf_dependencies(path)
        )
    return dict(
        packages=packages,
        native=binaries,
        embedded_candidates=sorted(embedded),
        python=platform.python_version(),
        platform=platform.platform(),
        arch=platform.machine(),
    )


def compare_versions(before, after):
    base, current = set(before), set(after)
    changed = {
        n
        for n in base & current
        if Version(before[n]["version"]) != Version(after[n]["version"])
    }
    return dict(
        added=sorted(current - base),
        removed=sorted(base - current),
        changed=sorted(changed),
        shared=sorted((base & current) - changed),
    )


def cdx_id(component):
    purl = component.get("purl", "")
    if not purl.startswith("pkg:pypi/"):
        return None
    name, _, version = purl.split("?", 1)[0].split("#", 1)[0][9:].partition("@")
    return norm(unquote(name)), unquote(version) or component["version"]


def coverage(snapshot, syft, cdx):
    active = {(n, p["version"]) for n, p in snapshot["packages"].items()}
    found = {
        (norm(p["name"]), p["version"])
        for p in syft["artifacts"]
        if p["foundBy"] == "python-installed-package-cataloger"
    }
    components = {pair for row in cdx["components"] if (pair := cdx_id(row))}
    if not found or not components or cdx.get("bomFormat") != "CycloneDX":
        raise ValueError(
            "expected both installed Python inventory and CycloneDX PyPI identifiers"
        )

    def compare(observed):
        return {
            "match": len(active & observed),
            "missing": sorted(active - observed),
            "extra": sorted(observed - active),
        }

    # File presence is a weaker claim than identifying a component or version.
    paths = {
        f["location"]["path"].removeprefix("./").lstrip("/"): f
        for f in syft.get("files", [])
    }
    files = snapshot["native"]
    matched = set(files) & set(paths)
    hashed = [
        key
        for key in matched
        if any(
            d["algorithm"].lower().replace("-", "") == "sha256"
            and d["value"] == files[key]["sha256"]
            for d in (paths[key].get("digests") or [])
        )
    ]
    return dict(
        syft_python=compare(found),
        cyclonedx_python=compare(components),
        native_files=len(files),
        paths_in_syft=len(matched),
        digests_in_syft=len(hashed),
        absent_paths=sorted(set(files) - matched),
        unconfirmed_digests=sorted(set(files) - set(hashed)),
        no_owner=sorted(k for k, v in files.items() if not v["owners"]),
        unreadable_headers=sorted(k for k, v in files.items() if v["needed"] is None),
    )


def report(folder, root):
    def read(stem):
        return json.loads((folder / (stem + ".json")).read_text())

    prior, post = (read(k + ".inventory") for k in ("before", "after"))
    before, after = prior["packages"], post["packages"]
    change = compare_versions(before, after)
    root = norm(root)
    if root not in change["added"]:
        raise ValueError(
            "extension must be absent before and present after the install"
        )
    names, edges, problems = resolve(root, after)
    host, extension, run = (folder / "revisions.txt").read_text().splitlines()
    manifest = {}
    coverage_by_side = {}
    for side, state in (("before", prior), ("after", post)):
        syft, cdx = read(side + ".syft"), read(side + ".cdx")
        if syft["descriptor"]["version"].lstrip("v") != "1.58.0":
            raise ValueError("unexpected scanner version")
        coverage_by_side[side] = coverage(state, syft, cdx)
        for kind in ("cdx", "syft", "inventory"):
            name = side + "." + kind + ".json"
            with (folder / name).open("rb") as f:
                manifest[name] = file_digest(f, "sha256").hexdigest()
    files = post["native"]
    owner_files = sorted(
        k for k, v in files.items() if set(names).intersection(v["owners"])
    )
    native_delta = {
        "added": sorted(files.keys() - prior["native"].keys()),
        "removed": sorted(prior["native"].keys() - files.keys()),
        "changed": sorted(
            p
            for p in files.keys() & prior["native"].keys()
            if files[p]["sha256"] != prior["native"][p]["sha256"]
        ),
    }
    digest, wheel = (folder / "wheel.sha256").read_text().split()
    return dict(
        run=run,
        host=host,
        tests_commit=extension,
        platform=post["platform"],
        python=post["python"],
        arch=post["arch"],
        package=root,
        wheel=Path(wheel).name,
        wheel_sha256=digest,
        api=after["deerflow-extension-api"]["version"],
        host_label=os.environ["HOST_VERSION"],
        syft="1.58.0",
        digests=manifest,
        all_packages=change,
        closure={
            k: sorted(set(v).intersection(names))
            for k, v in change.items()
            if k != "removed"
        },
        closure_versions={n: after[n]["version"] for n in names},
        closure_missing={
            key: [
                pair
                for pair in coverage_by_side["after"][key]["missing"]
                if pair[0] in names
            ]
            for key in ("syft_python", "cyclonedx_python")
        },
        edges=edges,
        problems=problems,
        installed_coverage=coverage_by_side,
        native_delta=native_delta,
        closure_native=owner_files,
        editable=sorted(n for n, v in after.items() if v["editable"]),
    )


if __name__ == "__main__":
    output = Path(os.environ["RUNNER_TEMP"])
    (phase,) = sys.argv[1:]
    if phase in ("before", "after"):
        site = Path(sysconfig.get_path("purelib")).resolve()
        if (
            not site.is_relative_to(Path(sys.prefix).resolve())
            or sys.prefix == sys.base_prefix
        ):
            raise ValueError("expected a dedicated host venv")
        data = snapshot(site)
        destination = output / (phase + ".inventory.json")
    elif phase == "report":
        data = report(output, os.environ["PACKAGE"])
        destination = output / "summary.json"
        print("Host packages:", {k: len(v) for k, v in data["all_packages"].items()})
        print("In the extension closure:", data["closure"])
        print("Metadata checks:", data["problems"])
        print("Unmatched closure entries:", data["closure_missing"])
        print("Native files in closure:", data["closure_native"])
        for phase, info in data["installed_coverage"].items():
            print(
                phase,
                "Python matches:",
                info["syft_python"]["match"],
                info["cyclonedx_python"]["match"],
                "native SHA-256 matches:",
                info["digests_in_syft"],
                "/",
                info["native_files"],
            )
    else:
        raise SystemExit("Use before, after or report")
    destination.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")
