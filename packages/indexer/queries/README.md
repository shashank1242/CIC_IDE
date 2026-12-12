# Snippet queries

Each `<lang>.scm` file holds tree-sitter queries that turn a syntax tree into snippets. These are CIC's own queries; the grammars' bundled `tags.scm` files were used only as a reference. All query files share one set of capture names:

| Capture | Put it on | Meaning |
|---|---|---|
| `@def.<kind>` | the definition node | A snippet. `<kind>` is one of function, method, class, interface, type, enum, module, impl, constant, macro, rule. |
| `@name` | an identifier inside the same pattern | The snippet's name. |
| `@receiver` | optional, same pattern | The owning type for out-of-line methods (Go receivers, `A::m` in C++, `M.f` in Lua). It qualifies the name and creates a `contains` edge. |
| `@trait` | optional, same pattern | The trait in `impl Trait for Type`; used only for the display name. |
| `@scope` | a node, plus `@name` | A namespace that only prefixes names and creates no snippet, such as C# or C++ namespaces. |
| `@ref.call` | an identifier | A bare call or instantiation of that name. |
| `@ref.member` | an identifier | A method call on some value (`obj.name()`). It only resolves to definitions in the same file, imported files or the same directory, because a name like `get` matches too much elsewhere. |
| `@ref.type` | an identifier | A use of that name as a type. |
| `@import` | the import statement | An import. Its target comes from `@import.source`, or from the statement text when that capture is missing. |
| `@import.source` | the module path or string | The imported module or file. |
| `@_x` | anything | Private captures, only for use in predicates. |

How the extractor uses them:

- **Nesting.**
  - Definitions inside a container (class, interface, impl, module, enum) become child snippets. Functions inside a class become methods.
  - Constants inside containers, and anything inside a function, stay part of their parent snippet.
- **Wrappers.** A snippet's range grows to include wrappers (`export`, decorators, `template<>`, `type (...)`) and the comments, attributes or annotations directly above it.
- **Merging.** Adjacent definitions with the same name and kind are merged. This covers multi-clause functions in Haskell and Elixir, and signatures followed by their bodies.
- **Leftovers.** Top-level code that belongs to no snippet becomes `block` snippets (imports, scripts, config), so every line of code lives somewhere.
