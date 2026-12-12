; ---- definitions
(class_declaration name: (identifier) @name) @def.class
(record_declaration name: (identifier) @name) @def.class
(interface_declaration name: (identifier) @name) @def.interface
(annotation_type_declaration name: (identifier) @name) @def.interface
(enum_declaration name: (identifier) @name) @def.enum
(method_declaration name: (identifier) @name) @def.method
(constructor_declaration name: (identifier) @name) @def.method

; ---- references
(method_invocation object: (_) name: (identifier) @ref.member)
(method_invocation !object name: (identifier) @ref.call)
(object_creation_expression type: (type_identifier) @ref.call)
(type_identifier) @ref.type

; ---- imports
(import_declaration (scoped_identifier) @import.source) @import
(import_declaration (identifier) @import.source) @import
