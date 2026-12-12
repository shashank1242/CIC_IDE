; ---- definitions
(function_definition (signature (call_expression . (identifier) @name))) @def.function
(macro_definition (signature (call_expression . (identifier) @name))) @def.macro
(assignment . (call_expression . (identifier) @name) (operator)) @def.function
(struct_definition (type_head (identifier) @name)) @def.class
(abstract_definition (type_head (identifier) @name)) @def.type
(module_definition name: (identifier) @name) @scope

; ---- references
(call_expression . (identifier) @ref.call)

; ---- imports (statement text is used)
(import_statement) @import
(using_statement) @import
