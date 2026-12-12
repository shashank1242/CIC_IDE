; ---- definitions
(function_definition name: (identifier) @name) @def.function
(class_definition name: (identifier) @name) @def.class
(decorated_definition definition: (function_definition name: (identifier) @name)) @def.function
(decorated_definition definition: (class_definition name: (identifier) @name)) @def.class
(module (expression_statement (assignment left: (identifier) @name)) @def.constant)

; ---- references
(call function: (identifier) @ref.call)
(call function: (attribute attribute: (identifier) @ref.member))
; class bases and classes passed as values (capitalised, to avoid matching local variables)
((argument_list (identifier) @ref.type) (#match? @ref.type "^[A-Z]"))
(type (identifier) @ref.type)

; ---- imports
(import_statement name: (dotted_name) @import.source) @import
(import_statement name: (aliased_import name: (dotted_name) @import.source)) @import
(import_from_statement module_name: (_) @import.source) @import
