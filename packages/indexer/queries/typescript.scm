; ---- definitions
(function_declaration name: (identifier) @name) @def.function
(generator_function_declaration name: (identifier) @name) @def.function
(class_declaration name: (type_identifier) @name) @def.class
(abstract_class_declaration name: (type_identifier) @name) @def.class
(method_definition name: (_) @name) @def.method
(abstract_method_signature name: (_) @name) @def.method
(public_field_definition
  name: (property_identifier) @name
  value: [(arrow_function) (function_expression)]) @def.method
(interface_declaration name: (type_identifier) @name) @def.interface
(type_alias_declaration name: (type_identifier) @name) @def.type
(enum_declaration name: (identifier) @name) @def.enum
(internal_module name: (_) @name) @def.module

(lexical_declaration
  (variable_declarator
    name: (identifier) @name
    value: [(arrow_function) (function_expression) (generator_function)])) @def.function
(variable_declaration
  (variable_declarator
    name: (identifier) @name
    value: [(arrow_function) (function_expression) (generator_function)])) @def.function
(lexical_declaration
  (variable_declarator name: (identifier) @name value: (class))) @def.class

(program (lexical_declaration (variable_declarator name: (identifier) @name)) @def.constant)
(program (export_statement (lexical_declaration (variable_declarator name: (identifier) @name)) @def.constant))

(expression_statement
  (assignment_expression
    left: (member_expression property: (property_identifier) @name)
    right: [(arrow_function) (function_expression)])) @def.function

; ---- references
(call_expression function: (identifier) @ref.call)
(call_expression function: (member_expression property: (property_identifier) @ref.member))
(new_expression constructor: (identifier) @ref.call)
(new_expression constructor: (member_expression property: (property_identifier) @ref.call))
(type_identifier) @ref.type
(extends_clause value: (identifier) @ref.type)

; ---- imports
(import_statement source: (string (string_fragment) @import.source)) @import
(export_statement source: (string (string_fragment) @import.source)) @import
((call_expression
   function: (identifier) @_req
   arguments: (arguments . (string (string_fragment) @import.source)))
 (#eq? @_req "require")) @import
((call_expression
   function: (import)
   arguments: (arguments . (string (string_fragment) @import.source)))) @import

; ---- names used as values (constants, functions passed around): kept only when the name is
; defined at the top level of this file or imported, and not declared inside the user
(identifier) @ref.value
(shorthand_property_identifier) @ref.value
(import_specifier name: (identifier) @import.name !alias)
(import_specifier name: (identifier) @import.name alias: (identifier) @import.alias)
(import_clause (identifier) @import.name)
(export_specifier name: (identifier) @skip)
(variable_declarator name: (identifier) @local)
(function_declaration name: (identifier) @local)
(shorthand_property_identifier_pattern) @local
(pair_pattern value: (identifier) @local)
(array_pattern (identifier) @local)
(rest_pattern (identifier) @local)
(arrow_function parameter: (identifier) @local)
(catch_clause parameter: (identifier) @local)
(for_in_statement left: (identifier) @local)
(required_parameter pattern: (identifier) @local)
(optional_parameter pattern: (identifier) @local)
