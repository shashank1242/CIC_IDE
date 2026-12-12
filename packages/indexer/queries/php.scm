; ---- definitions
(function_definition name: (name) @name) @def.function
(class_declaration name: (name) @name) @def.class
(interface_declaration name: (name) @name) @def.interface
(trait_declaration name: (name) @name) @def.class
(enum_declaration name: (name) @name) @def.enum
(method_declaration name: (name) @name) @def.method
(namespace_definition name: (namespace_name) @name body: (compound_statement)) @scope

; ---- references
(function_call_expression function: (name) @ref.call)
(function_call_expression function: (qualified_name (name) @ref.call))
(member_call_expression name: (name) @ref.member)
(scoped_call_expression name: (name) @ref.call)
(object_creation_expression (name) @ref.call)
(object_creation_expression (qualified_name (name) @ref.call))
(base_clause (name) @ref.type)
(class_interface_clause (name) @ref.type)

; ---- imports
(namespace_use_clause (qualified_name) @import.source) @import
(namespace_use_clause (name) @import.source) @import
(require_expression (string (string_content) @import.source)) @import
(require_once_expression (string (string_content) @import.source)) @import
(include_expression (string (string_content) @import.source)) @import
(include_once_expression (string (string_content) @import.source)) @import
