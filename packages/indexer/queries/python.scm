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

; ---- names used as values: kept only when the name is defined at the top level of this file
; or imported, and not assigned inside the user
(identifier) @ref.value
(import_from_statement name: (dotted_name (identifier) @import.name))
(import_from_statement name: (aliased_import name: (dotted_name (identifier) @import.name) alias: (identifier) @import.alias))
(dotted_name (identifier) @skip)
(attribute attribute: (identifier) @skip)
(keyword_argument name: (identifier) @skip)
(parameters (identifier) @local)
(lambda_parameters (identifier) @local)
(default_parameter name: (identifier) @local)
(typed_parameter (identifier) @local)
(typed_default_parameter name: (identifier) @local)
(assignment left: (identifier) @local)
(for_statement left: (identifier) @local)
(for_in_clause left: (identifier) @local)
(pattern_list (identifier) @local)
(tuple_pattern (identifier) @local)
(as_pattern_target (identifier) @local)
