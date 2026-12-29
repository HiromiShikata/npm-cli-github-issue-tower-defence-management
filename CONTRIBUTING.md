# CONTRIBUTING

First off, thank you for considering contributing to our project. We value all our contributors and the insights they bring to the table.

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Design Concept: Fleet Resource Usage](#design-concept-fleet-resource-usage)
- [Coding Guidelines](#coding-guidelines)
  - [Clean Architecture Rules](#clean-architecture-rules)
  - [Type-Safe Programming](#type-safe-programming)
- [Writing Tests](#writing-tests)
- [How to Submit Changes](#how-to-submit-changes)
- [Recognition](#recognition)
- [Getting Help](#getting-help)

## Code of Conduct

We expect everyone participating in this project to adhere to our Code of Conduct. Below are the main points, but we encourage you to read the full Code of Conduct.

- Treat everyone with respect.
- Avoid making assumptions about other people's identities and experiences.
- Keep criticism constructive and respectful.
- Report any incidents of harassment or inappropriate behavior to the project maintainers.

## Design Concept: Fleet Resource Usage

Contributors should build fleet scheduling so that every worker host keeps its CPU busy and fleet tasks finish as quickly as possible without waste. The bottleneck resource should stay busy, following the Theory of Constraints: a host should keep starting workers while work is queued, and a host whose run queue is already long should not receive more work.

Worker count should not be tied to CPU count. Sleeping workers waiting on the model API, CI, reviews, or browsers do not use CPU. Admission is decided per resource, and a host is refused when any one resource is short:

- CPU: the mean number of waiting tasks per logical CPU from the run queue state file, which a monitor on each host writes once per second. A mean above 600 refuses. A missing, malformed, or stale (older than 5 seconds) record never refuses for CPU.
- Memory: the available memory (`MemAvailable`) must stay at or above 36864 MiB on each host. The main machine adds 5120 MiB per live interactive session, up to 10240 MiB, so that the human's sessions keep room.
- Disk: the root filesystem must keep at least 5 GiB free, and a remote host must keep at least 1 GiB free in its home directory.
- A remote host is also refused while its launcher pause marker is younger than 60 seconds, or when its TDPM `current` link basename differs from this machine's link basename. Missing links compare as empty strings. A paused host is not read.

Load average is not used, because it includes disk-wait tasks and says nothing about the run queue that a new worker would join. Waiting counts never change the order in which hosts are tried. A launch holds the lock of its host until `aw` returns, so two schedule processes never start workers on the same host from the same reading. A launch waits for the lock of the host it selected, and uses a later host only when the selected host is no longer eligible, so the main machine is not used while a remote host can still take the work. A host whose `aw` launch fails is paused for 60 seconds in every schedule process, so the same failure does not repeat across runs.

Resource allocation—how many workers to start and on which host, based on each host's state including remote hosts—must belong to the TDPM CLI. The `aw` launcher must remain a thin wrapper without complex logic or resource-allocation decisions. Logic added to the wrapper during experimentation should move into the TDPM CLI once the policy settles. The TDPM CLI chooses the host and passes it to `aw` in `AW_LAUNCH_HOST`; the host list and the thresholds are read from the fleet configuration (see `selectWorkerLaunchHost` in the README).

Launch records are written on every attempt before `aw` starts and are read on the local host and every configured remote host. If a host is unreachable, the issue is left in Preparation. A host restart, daemon or API-proxy interruption, host removal, or pre-start refusal returns the issue to Awaiting Workspace without counting a failure. Launches repeat during the schedule cycle at `dispatchRepeatIntervalSeconds` and the orphan check does not revert an issue whose launch is still in flight.

Environments should be stateless: discard a working copy when its work ends, and keep only caches whose removal would make work slower. Periodic maintenance jobs, such as virus scans, must run at a level that does not slow fleet work.

## Coding Guidelines

### Clean Architecture Rules

Our project follows the principles of Clean Architecture. This means that we separate concerns, make the project independent of any frameworks, and make it testable and independent of the UI.

In addition, our domain layer should not depend on the adapter layer. Please ensure that any contributions you make maintain this separation and adhere to these principles.

### Type-Safe Programming

We aim for a type-safe programming style, so please avoid using `any` or `as`. Instead, use type guards or other means to determine types.

### Code Style

- As a general rule, please refrain from writing comments in source code whenever possible.
  - Your first approach should be to make your variable and function names as descriptive and self-explanatory as possible.
  - Only when this is not sufficient, and the functionality or purpose of the code is not immediately clear, should comments be used.
- We encourage the use of the arrow function style as much as possible. It offers a more concise syntax and aligns with contemporary JavaScript practices. Please favor this style when contributing to our codebase.

## How to Submit Changes

Once you've identified a bug or an enhancement you'd like to work on, follow these steps to make and submit your changes:

1. Fork the repository.
2. Create a new branch.
3. Make your changes, ensuring you follow our coding conventions and style guide.
4. Write tests for your changes.
5. Submit a pull request.

Please note that we may take a while to respond, but we appreciate your patience. We aim to make the contribution process as transparent as possible and will keep you updated every step of the way.

## Getting Help

If you need help or have any questions, please create an issue in the project's GitHub repository. We aim to respond to issues promptly and appreciate your patience.

Again, thank you for considering contributing to our project. Your input is valuable, and we look forward to working with you.
