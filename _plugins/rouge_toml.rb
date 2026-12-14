# frozen_string_literal: true

# Replaces Rouge 4.1.2's TOML lexer for ```toml fences.
#
# The bundled lexer matches keys with `\S+` before it tries strings, so inside an
# inline table `version = "=1.54.1"` reads `"` as a key followed by `=`. From there
# strings and keys swap places across line breaks and the block fills with `.err`
# tokens (Cargo.toml in rust-axum-rest-api, rust-macros-unsafe). This lexer limits
# keys to TOML's bare/quoted/dotted key grammar and scans strings before keys.
#
# Token types match the bundled lexer, so the existing syntax colours apply as-is.
# Registered under the same tag; being defined after Rouge loads, it wins the lookup.
# Builds run `bundle exec jekyll build` in Actions (deploy.yml), not GitHub's safe
# mode, so _plugins/ is loaded.
# Rouge 업그레이드 시 내장 TOML lexer 수정 여부 재확인 후 이 오버라이드 제거 검토

require "rouge"

module Rouge
  module Lexers
    class TOMLFixed < RegexLexer
      title "TOML"
      desc "the TOML configuration format (site override of Rouge's TOML lexer)"
      tag "toml"
      filenames "*.toml", "Pipfile", "poetry.lock"
      mimetypes "text/x-toml"

      simple_key = %r/(?:[A-Za-z0-9_-]+|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')/
      key = %r/#{simple_key}(?:[ \t]*\.[ \t]*#{simple_key})*/

      state :root do
        rule %r/\s+/, Text
        rule %r/#.*$/, Comment
        # [table] and [[array.of.tables]] headers
        rule %r/\[\[?[ \t]*#{key}[ \t]*\]\]?/, Name::Namespace
        rule %r/(#{key})([ \t]*)(=)/ do
          groups Name::Property, Text, Punctuation
          push :value
        end
        rule %r/[^\s#]+/, Error
      end

      # one top-level value; ends at the line break (arrays and multi-line
      # strings span lines inside their own states)
      state :value do
        rule %r/\r?\n/, Text, :pop!
        rule %r/[ \t]+/, Text
        rule %r/#.*$/, Comment
        mixin :literal
      end

      state :literal do
        rule %r/"""/, Str, :mdq
        rule %r/"/, Str, :dq
        rule %r/'''/, Str, :msq
        rule %r/'/, Str, :sq

        rule %r/\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?/, Literal::Date
        rule %r/\d{2}:\d{2}:\d{2}(?:\.\d+)?/, Literal::Date

        rule %r/[+-]?\d+(?:_\d+)*\.\d+(?:_\d+)*(?:[eE][+-]?\d+(?:_\d+)*)?/, Num::Float
        rule %r/[+-]?\d+(?:_\d+)*[eE][+-]?\d+(?:_\d+)*/, Num::Float
        rule %r/[+-]?(?:nan|inf)\b/, Num::Float
        rule %r/0x\h+(?:_\h+)*/, Num::Hex
        rule %r/0o[0-7]+(?:_[0-7]+)*/, Num::Oct
        rule %r/0b[01]+(?:_[01]+)*/, Num::Bin
        rule %r/[+-]?\d+(?:_\d+)*/, Num::Integer
        rule %r/(?:true|false)\b/, Keyword::Constant

        rule %r/\{/, Punctuation, :inline
        rule %r/\[/, Punctuation, :array
        rule %r/,/, Punctuation
        rule %r/[^\s,\]\}#]+/, Error
      end

      state :array do
        rule %r/\s+/, Text
        rule %r/#.*$/, Comment
        rule %r/\]/, Punctuation, :pop!
        mixin :literal
      end

      state :inline do
        rule %r/\s+/, Text
        rule %r/\}/, Punctuation, :pop!
        rule %r/,/, Punctuation
        rule %r/(#{key})([ \t]*)(=)/ do
          groups Name::Property, Text, Punctuation
        end
        mixin :literal
      end

      state :esc do
        rule %r/\\(?:[btnfr"\\]|u\h{4}|U\h{8})/, Str::Escape
        rule %r/\\\n\s*/, Str::Escape
      end

      state :dq do
        rule %r/"/, Str, :pop!
        rule %r/\r?\n/, Error, :pop!
        mixin :esc
        rule %r/[^"\\\r\n]+/, Str
        rule %r/\\/, Str
      end

      state :mdq do
        rule %r/"""/, Str, :pop!
        mixin :esc
        rule %r/[^"\\]+/, Str
        rule %r/["\\]/, Str
      end

      state :sq do
        rule %r/'/, Str, :pop!
        rule %r/\r?\n/, Error, :pop!
        rule %r/[^'\r\n]+/, Str
      end

      state :msq do
        rule %r/'''/, Str, :pop!
        rule %r/[^']+/, Str
        rule %r/'/, Str
      end
    end
  end
end
