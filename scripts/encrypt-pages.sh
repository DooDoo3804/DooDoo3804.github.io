#!/usr/bin/env bash
#
# encrypt-pages.sh — Encrypt pages with `protected: true` front matter using StatiCrypt.
# Usage: bash scripts/encrypt-pages.sh "your-password"
#
# Run AFTER `jekyll build` so that _site/ already contains the rendered HTML.

set -euo pipefail

PASSWORD="${1:-${PAGE_PASSWORD:-}}"

if [ -z "$PASSWORD" ]; then
  # Check if any source files actually have protected: true
  PROTECTED_EXISTS=false
  for f in $(find . -maxdepth 1 \( -name "*.md" -o -name "*.html" \) -not -path "./_site/*" -not -path "./_*/*"); do
    if awk 'NR==1 && !/^---$/{exit 1} /^---$/{n++; next} n==1 && /^protected:[ \t]*true/{found=1; exit} n>=2{exit} END{if (!found) exit 1}' "$f" 2>/dev/null; then
      PROTECTED_EXISTS=true
      break
    fi
  done

  if [ "$PROTECTED_EXISTS" = true ]; then
    echo "Error: Protected pages exist but no password provided."
    echo "Set PAGE_PASSWORD env var or pass as argument: bash scripts/encrypt-pages.sh \"your-password\""
    exit 1
  else
    echo "No password provided and no protected pages found. Skipping encryption."
    exit 0
  fi
fi

SITE_DIR="_site"
# Site-styled lock screen (copy, tokens, a11y); decryption script is StatiCrypt 3.5.4's own.
TEMPLATE="$(dirname "$0")/staticrypt-template.html"
[ -f "$TEMPLATE" ] || { echo "Error: template not found: $TEMPLATE"; exit 1; }

if [ ! -d "$SITE_DIR" ]; then
  echo "Error: $SITE_DIR not found. Run 'bundle exec jekyll build' first."
  exit 1
fi

# Check if a file has `protected: true` in its YAML front matter.
# Front matter must start on line 1 with `---`.
has_protected_frontmatter() {
  awk 'NR==1 && !/^---$/{exit 1} /^---$/{n++; next} n==1 && /^protected:[ \t]*true/{found=1; exit} n>=2{exit} END{if (!found) exit 1}' "$1" 2>/dev/null
}

ENCRYPTED_COUNT=0

echo "Scanning for protected pages..."

for f in $(find . -maxdepth 1 \( -name "*.md" -o -name "*.html" \) -not -path "./$SITE_DIR/*" -not -path "./_*/*"); do
  has_protected_frontmatter "$f" || continue

  # Derive the corresponding _site output path
  basename_no_ext=$(basename "$f" | sed -E 's/\.(md|html)$//')

  if [ "$basename_no_ext" = "index" ]; then
    target="$SITE_DIR/index.html"
  else
    target="$SITE_DIR/$basename_no_ext/index.html"
  fi

  # Also check flat HTML path (non-pretty permalinks)
  if [ ! -f "$target" ]; then
    target="$SITE_DIR/${basename_no_ext}.html"
  fi

  if [ ! -f "$target" ]; then
    echo "  Warning: Built file not found for $f. Skipping."
    continue
  fi

  echo "  Encrypting: $target"

  # Encrypt to a temp directory, then copy back in place
  tmpdir=$(mktemp -d)
  # Pinned to the exact version from package-lock.json (^3.5.4 → 3.5.4)
  npx staticrypt@3.5.4 "$target" \
    -p "$PASSWORD" \
    --short \
    -d "$tmpdir" \
    -t "$TEMPLATE" \
    --template-title "비공개 노트" \
    --template-instructions "비밀번호를 입력하면 이 노트가 열립니다." \
    --template-button "열기" \
    --template-remember "이 기기에서 기억하기" \
    --template-error "비밀번호가 맞지 않습니다. 다시 입력해 주세요." \
    --template-toggle-show "보기" \
    --template-toggle-hide "숨기기"

  # StatiCrypt outputs to $tmpdir/<filename>
  encrypted="$tmpdir/$(basename "$target")"
  if [ -f "$encrypted" ]; then
    cp "$encrypted" "$target"
    ENCRYPTED_COUNT=$((ENCRYPTED_COUNT + 1))
  else
    echo "  Warning: Encrypted output not found for $target"
  fi
  rm -rf "$tmpdir"
done

if [ "$ENCRYPTED_COUNT" -eq 0 ]; then
  echo "No pages with 'protected: true' found. Nothing to encrypt."
else
  echo "Done. Encrypted $ENCRYPTED_COUNT page(s)."
fi
