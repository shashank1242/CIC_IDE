; ---- definitions
(function name: (variable) @name) @def.function
(bind name: (variable) @name) @def.function
(signature name: (variable) @name) @def.function
(data_type name: (name) @name) @def.type
(newtype name: (name) @name) @def.type
(type_synomym name: (name) @name) @def.type
(class name: (name) @name) @def.interface

; ---- references
(apply function: (variable) @ref.call)
(constructor) @ref.type

; ---- imports
(import module: (module) @import.source) @import
