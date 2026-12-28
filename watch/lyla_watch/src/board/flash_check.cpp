#include "flash_check.h"

#include <esp_partition.h>
#include <cstdint>
#include <cstring>

bool flashHighCheck() {
  const esp_partition_t* part =
      esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY, "head");
  if (!part) return false;
  constexpr size_t kBlock = 4096;
  const size_t at = part->size - kBlock;
  uint8_t wrote[256], read[256] = {};
  for (size_t i = 0; i < sizeof wrote; i++) wrote[i] = static_cast<uint8_t>(i ^ 0xA5);
  const bool ok = esp_partition_erase_range(part, at, kBlock) == ESP_OK &&
                  esp_partition_write(part, at, wrote, sizeof wrote) == ESP_OK &&
                  esp_partition_read(part, at, read, sizeof read) == ESP_OK &&
                  memcmp(wrote, read, sizeof wrote) == 0;
  return esp_partition_erase_range(part, at, kBlock) == ESP_OK && ok;
}
