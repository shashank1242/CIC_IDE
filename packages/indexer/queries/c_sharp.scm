; ---- definitions
(class_declaration name: (identifier) @name) @def.class
(struct_declaration name: (identifier) @name) @def.class
(record_declaration name: (identifier) @name) @def.class
(interface_declaration name: (identifier) @name) @def.interface
(enum_declaration name: (identifier) @name) @def.enum
(delegate_declaration name: (identifier) @name) @def.type
(method_declaration name: (identifier) @name) @def.method
(constructor_declaration name: (identifier) @name) @def.method
(namespace_declaration name: (_) @name) @scope

; ---- references
(invocation_expression function: (identifier) @ref.call)
(invocation_expression function: (member_access_expression name: (identifier) @ref.member))
(object_creation_expression type: (identifier) @ref.call)
(base_list (identifier) @ref.type)
(variable_declaration type: (identifier) @ref.type)
(parameter type: (identifier) @ref.type)

; ---- imports
(using_directive (qualified_name) @import.source) @import
(using_directive (identifier) @import.source) @import
