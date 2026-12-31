import unittest
from pathlib import Path

from inventory import compare_versions, coverage, native, resolve


def package(*spec, version="1"):
    return {"version": version, "requires": spec}


class Measurements(unittest.TestCase):
    def test_closure_with_late_extra_and_cycle(self):
        pkgs = {
            "demo": package("base", "bridge", "old; python_version<'3.8'"),
            "base": package("demo", "extras; extra=='http'"),
            "bridge": package("Base[http]"),
            "extras": package(),
            "host-only": package(),
        }
        names, edges, problems = resolve("Demo", pkgs)
        self.assertEqual(names, ["base", "bridge", "demo", "extras"])
        self.assertIn(("base", "extras"), edges)
        self.assertFalse(problems)

    def test_missing_and_out_of_range_not_silently_accepted(self):
        pkgs = {"app": package("missing", "Bound>=2.0"), "bound": package()}
        self.assertEqual(
            resolve("app", pkgs)[2],
            ["app wants bound>=2.0, saw 1", "not installed: missing"],
        )

    def test_versions(self):
        pre = {"api": package(version="2.3.0-dev"), "lib": package(), "lost": package()}
        post = {
            "api": package(version="2.3.0.dev0"),
            "lib": package(version="2"),
            "new": package(),
        }
        self.assertEqual(
            compare_versions(pre, post),
            {
                "added": ["new"],
                "removed": ["lost"],
                "changed": ["lib"],
                "shared": ["api"],
            },
        )

    def test_filenames(self):
        for name in ("x.so", "x.so.9.2", "x.DLL", "y.dylib", "foo.pyd"):
            self.assertTrue(native(Path(name)))
        self.assertFalse(native(Path("notes.something")))

    def test_paths_do_not_establish_component_identity(self):
        installed = {
            "packages": {"app-demo": package(), "base": package()},
            "native": {
                "lib/x.so": {"owners": ["base"], "sha256": "a", "needed": []},
                "y.dll": {"owners": [], "sha256": "b", "needed": None},
            },
        }
        syft = {
            "artifacts": [
                {
                    "foundBy": "python-installed-package-cataloger",
                    "name": "app_demo",
                    "version": "1",
                },
                {"foundBy": "sbom-cataloger", "name": "base", "version": "1"},
            ],
            "files": [
                {
                    "location": {"path": "/lib/x.so"},
                    "digests": [{"algorithm": "sha256", "value": "wrong"}],
                }
            ],
        }
        cdx = {
            "bomFormat": "CycloneDX",
            "components": [
                {"purl": "pkg:pypi/base@1"},
                {"purl": "pkg:pypi/app_demo@2?qualifier=val"},
                {"purl": "pkg:npm/app-demo@1"},
            ],
        }
        observed = coverage(installed, syft, cdx)
        self.assertEqual(observed["paths_in_syft"], 1)
        self.assertEqual(observed["digests_in_syft"], 0)
        self.assertEqual(observed["absent_paths"], ["y.dll"])
        self.assertEqual(observed["no_owner"], ["y.dll"])
        self.assertEqual(observed["syft_python"]["missing"], [("base", "1")])
        self.assertEqual(observed["cyclonedx_python"]["missing"], [("app-demo", "1")])
        self.assertEqual(observed["cyclonedx_python"]["extra"], [("app-demo", "2")])
        syft["files"][0]["digests"][0]["value"] = "a"
        self.assertEqual(coverage(installed, syft, cdx)["digests_in_syft"], 1)
        with self.assertRaises(ValueError):
            coverage(installed, syft, {"bomFormat": "CycloneDX", "components": []})


if __name__ == "__main__":
    unittest.main()
