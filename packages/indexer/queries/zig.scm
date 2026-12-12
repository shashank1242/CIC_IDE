; ---- definitions
(function_declaration name: (identifier) @name) @def.function
(variable_declaration (identifier) @name (struct_declaration)) @def.class
(variable_declaration (identifier) @name (union_declaration)) @def.class
(variable_declaration (identifier) @name (enum_declaration)) @def.enum
(test_declaration (string (string_content) @name)) @def.function

; ---- references
(call_expression function: (identifier) @ref.call)
(call_expression function: (field_expression member: (identifier) @ref.member))

; ---- imports
((builtin_function
   (builtin_identifier) @_b
   (arguments (string (string_content) @import.source)))
 (#eq? @_b "@import")) @import
