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

Contributors should build fleet scheduling so that every worker host keeps its CPU busy and fleet tasks finish as quickly as possible without waste. The bottleneck resource should stay busy, following the Theory of Constraints: each host should run at a load slightly above its CPU count, never idle while work is queued and never far above it. A much higher load only multiplies work in progress and memory use, raises swap and disk wait, and lowers throughput.

Worker count should not be tied to CPU count. Sleeping workers waiting on the model API, CI, reviews, or browsers do not use CPU. Admission should instead use measured host load—Linux load average includes runnable and disk-wait tasks—together with the not-yet-visible load of workers just admitted, memory, swap, and disk-wait limits. The margin must also cover daemon-loop latency.

Resource allocation—how many workers to start and on which host, based on each host's state including remote hosts—must belong to the TDPM CLI. The `aw` launcher must remain a thin wrapper without complex logic or resource-allocation decisions. Logic added to the wrapper during experimentation should move into the TDPM CLI once the policy settles.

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
