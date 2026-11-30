#!/usr/bin/env bash

# Exit right away if there are any errors (e.g. yq or another tool isn't installed)
set -e

game_directory="/home/${USER}/.local/share/Steam/steamapps/common/Sid Meier's Civilization VI"

if [ -z "${2}" ]; then
    echo 'Error: Please provide a BLP file to re-sign and path to re-signed BLP' >&2
    echo "Usage: $0 INPUT_BLP_FILE OUTPUT_BLP_FILE"
    exit 1
fi
input_blp_file="${1}"
output_blp_file="${2}"

# TODO: Replace this with the public key for the DLC
mod_public_key=$(dd if="${game_directory}/Civ6" bs=1 skip=$((0x4377230)) count=270 status=none \
  | openssl rsa -RSAPublicKey_in -inform DER 2>/dev/null)
# Mod-signing key (matches the key embedded in the SDK cooker)
mod_private_key=$(dd if="${game_directory}/Civ6" bs=1 skip=$((0x4377340)) count=1191 status=none \
  | openssl rsa -inform DER 2>/dev/null)



# Validate the signature to make sure we have the correct public key
blp_package_data_offset=$(od -An -tu4 -j 8 -N 4 "${input_blp_file}" | tr -d " ")
blp_package_data_size=$(od -An -tu4 -j 12 -N 4 "${input_blp_file}" | tr -d " ")

blp_header_1=$(dd if="$input_blp_file" bs=1 count=$((0x48)) status=none | base64 -w 0)
blp_header_2=$(dd if="$input_blp_file" bs=1 skip=$((0x48)) count=$((0x100)) status=none | base64 -w 0)
blp_signature=$(dd if="$input_blp_file" bs=1 skip=$((0x148)) count=$((0x100)) status=none | base64 -w 0)
blp_package=$(dd if="$input_blp_file" bs=1 skip=$blp_package_data_offset count=$blp_package_data_size oflag=append conv=notrunc status=none  | base64 -w 0)

openssl dgst -sha256 -verify <(printf "%s" "$mod_public_key") \
  -signature <(printf "%s" "$blp_signature" | base64 -d) \
  <(printf "%s" "$blp_header_1" "$blp_header_2" "$blp_package" | base64 -d)



# Decrypt the encrypted section of the file
decrypted_header_2=$(openssl pkeyutl -verifyrecover -pubin -inkey <(printf "%s" "$mod_public_key") \
	-pkeyopt rsa_padding_mode:pkcs1 \
	-in <(dd if="$input_blp_file" bs=1 skip=$((0x48)) count=256 status=none) | base64 -w 0)
# Sanity check that the decrypted content length is what we expect
# test "$(printf '%s' "$decrypted_header_2" | wc -c )" -eq 172
if ! test "$(printf '%s' "$decrypted_header_2" | base64 -d | wc -c)" -eq 128; then
  echo "Error: decrypted header 2 byte length is incorrect" >&2
  exit 1
fi

# Re-encrypt the encrypted section with the mod private key
new_header_2=$(openssl rsautl -sign -inkey <(printf "%s" "$mod_private_key") \
	-in <(printf "%s" "$decrypted_header_2" | base64 -d) | base64 -w 0)
if ! test "$(printf '%s' "$new_header_2" | base64 -d | wc -c)" -eq 256; then
  echo "Error: New header 2 byte length is incorrect" >&2
  exit 1
fi

# Re-sign with the mod public key
new_signature=$(openssl dgst -sha256 -sign <(printf "%s" "$mod_private_key") \
  <(printf "%s" "$blp_header_1" "$new_header_2" "$blp_package" | base64 -d) | base64 -w 0)
if ! test "$(printf '%s' "$new_signature" | base64 -d | wc -c)" -eq 256; then
  echo "Error: New signature byte length is incorrect" >&2
  exit 1
fi

# Validate the signature as a final sanity check
openssl dgst -sha256 -verify <(printf "%s" "$mod_public_key") \
  -signature <(printf "%s" "$new_signature" | base64 -d) \
  <(printf "%s" "$blp_header_1" "$new_header_2" "$blp_package" | base64 -d)

# Write to the new BLP
cp "${input_blp_file}" "${output_blp_file}"
printf '%s' "$new_header_2" | base64 -d |
  dd of="$output_blp_file" bs=1 seek=$((0x48)) conv=notrunc status=none
printf '%s' "$new_signature" | base64 -d |
  dd of="$output_blp_file" bs=1 seek=$((0x148)) conv=notrunc status=none
