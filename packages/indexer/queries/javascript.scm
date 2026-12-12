; ---- definitions
(function_declaration name: (identifier) @name) @def.function
(generator_function_declaration name: (identifier) @name) @def.function
(class_declaration name: (_) @name) @def.class
(method_definition name: (_) @name) @def.method
(field_definition
  property: (property_identifier) @name
  value: [(arrow_function) (function_expression)]) @def.method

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

; module-level constants (top level or exported)
(program (lexical_declaration (variable_declarator name: (identifier) @name)) @def.constant)
(program (export_statement (lexical_declaration (variable_declarator name: (identifier) @name)) @def.constant))

; CommonJS: module.exports.x = function () {} / exports.x = () => {}
(expression_statement
  (assignment_expression
    left: (member_expression property: (property_identifier) @name)
    right: [(arrow_function) (function_expression)])) @def.function

; ---- references
(call_expression function: (identifier) @ref.call)
(call_expression function: (member_expression property: (property_identifier) @ref.member))
(new_expression constructor: (identifier) @ref.call)
(new_expression constructor: (member_expression property: (property_identifier) @ref.call))
(class_heritage (identifier) @ref.type)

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
