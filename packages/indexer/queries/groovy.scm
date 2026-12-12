; ---- definitions
(class_declaration name: (identifier) @name) @def.class
(method_declaration name: (identifier) @name) @def.method
(function_definition name: (identifier) @name) @def.function

; ---- references
(method_invocation object: (_) name: (identifier) @ref.member)
(method_invocation !object name: (identifier) @ref.call)

; ---- imports
(import_declaration (_) @import.source) @import
