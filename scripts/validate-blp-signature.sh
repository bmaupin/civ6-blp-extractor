#!/usr/bin/env bash

# Exit right away if there are any errors (e.g. yq or another tool isn't installed)
set -e

game_directory="/home/${USER}/.local/share/Steam/steamapps/common/Sid Meier's Civilization VI"

if [ -z "${1}" ]; then
    echo 'Error: Please provide a BLP file to validate' >&2
    echo "Usage: $0 BLP_FILE"
    exit 1
fi
blp_file="${1}"

# Mod-signing key (matches the key embedded in the SDK cooker)
mod_public_key=$(dd if="${game_directory}/Civ6" bs=1 skip=70742576 count=270 status=none \
  | openssl rsa -RSAPublicKey_in -inform DER 2>/dev/null)

blp_package_data_offset=$(od -An -tu4 -j 8 -N 4 "${blp_file}" | tr -d " ")
blp_package_data_size=$(od -An -tu4 -j 12 -N 4 "${blp_file}" | tr -d " ")

blp_header=$(dd if="$blp_file" bs=1 count=328 status=none | base64 -w 0)
blp_signature=$(dd if="$blp_file" bs=1 skip=328 count=256 status=none | base64 -w 0)
blp_package=$(dd if="$blp_file" bs=1 skip=$blp_package_data_offset count=$blp_package_data_size oflag=append conv=notrunc status=none  | base64 -w 0)

openssl dgst -sha256 -verify <(printf "%s" "$mod_public_key") \
  -signature <(printf "%s" "$blp_signature" | base64 -d) \
  <(printf "%s" "$blp_header" "$blp_package" | base64 -d)
