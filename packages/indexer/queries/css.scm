; ---- definitions
(rule_set (selectors) @name) @def.rule
(keyframes_statement (keyframes_name) @name) @def.rule

; ---- imports
(import_statement (string_value) @import.source) @import
(import_statement (call_expression (arguments (string_value) @import.source))) @import
