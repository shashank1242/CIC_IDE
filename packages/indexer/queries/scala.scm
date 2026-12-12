; ---- definitions
(object_definition name: (identifier) @name) @def.class
(class_definition name: (identifier) @name) @def.class
(trait_definition name: (identifier) @name) @def.interface
(enum_definition name: (identifier) @name) @def.enum
(function_definition name: (identifier) @name) @def.function
(function_declaration name: (identifier) @name) @def.function
(compilation_unit (val_definition pattern: (identifier) @name) @def.constant)

; ---- references
(call_expression function: (identifier) @ref.call)
(call_expression function: (field_expression field: (identifier) @ref.member))
(instance_expression (type_identifier) @ref.call)
(type_identifier) @ref.type

; ---- imports (no source capture: the statement text is used)
(import_declaration) @import
