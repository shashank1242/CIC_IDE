; ---- definitions
(value_definition (let_binding pattern: (value_name) @name)) @def.function
(type_definition (type_binding name: (type_constructor) @name)) @def.type
(module_definition (module_binding (module_name) @name)) @def.module

; ---- references
(application_expression function: (value_path (value_name) @ref.call))

; ---- imports
(open_module module: (module_path) @import.source) @import
