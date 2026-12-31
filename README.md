# What changed when I installed the wheel?

I compare the packages in one Linux environment immediately before and after a single installation. I run the extension tests against that same environment. The job records observations for [the compatibility pilot](https://github.com/bytedance/deer-flow/issues/10042#issuecomment-8212427937). It has read access to repository content and does not publish packages.

I use two [Registry snapshots](https://github.com/deer-flow/deer-flow-registry/actions/runs/52711786593). Notebook Preview on the development host and AnySearch on 2.2.0 are the two Registry pairs at [7a0355b](https://github.com/deer-flow/deer-flow-registry/tree/7a0355b5591b29bf89465e4b34a0bdc8f09bd8d5/catalog/extensions). The opposite pairs are comparison runs. The workflow pins the wheel digests, test sources, host commits and Syft archive.

## Read one job

* Start with `compatibility.xml` for the test result. Each job runs the tests once. A failed measurement step can leave a usable test result.
* Check `summary.json` for the wheel digest, API version, host commit, run attempt and file checksums. Compare `all_packages` with `closure_versions`. I follow active Requires-Dist entries from the installed distribution, including requested extras. Shared means already installed at the same version. Inspect `problems` for unresolved requirements.
* Read `closure_missing` alongside the host totals. The first comparison uses Syft's installed Python cataloger. The second looks for PyPI package URLs in the CycloneDX components. An embedded inventory can contribute identifiers to CycloneDX.
* Open `before.json` and `after.json` to compare the actual serializer functions under both import orders. The package list alone cannot tell which implementation ran.

## Limits

I scan the host's Python site-packages. The inventory lists editable distributions separately. This scan excludes their external source trees, the OS and other environments. For native files I record paths, RECORD owners, SHA-256 and ELF DT_NEEDED entries. A matching digest only identifies the file. Statically linked libraries, their versions and the runtime location of shared libraries may remain unknown. I make no vulnerability or release decision from these results.

The comparison logic can be tested with `python -B -m unittest -v test_inventory` on Python 3.12 with packaging installed. The compatibility workflow uses the locked host on GitHub Actions.
