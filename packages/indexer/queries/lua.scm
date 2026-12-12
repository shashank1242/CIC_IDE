; ---- definitions
(function_declaration name: (identifier) @name) @def.function
(function_declaration
  name: (dot_index_expression table: (identifier) @receiver field: (identifier) @name)) @def.function
(function_declaration
  name: (method_index_expression table: (identifier) @receiver method: (identifier) @name)) @def.method
(assignment_statement
  (variable_list name: (identifier) @name)
  (expression_list value: (function_definition))) @def.function

; ---- references
(function_call name: (identifier) @ref.call)
(function_call name: (dot_index_expression field: (identifier) @ref.member))
(function_call name: (method_index_expression method: (identifier) @ref.member))

; ---- imports
((function_call
   name: (identifier) @_r
   arguments: (arguments . (string content: (string_content) @import.source)))
 (#eq? @_r "require")) @import
