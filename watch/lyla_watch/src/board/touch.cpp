#include "touch.h"

#include <Arduino_DriveBus_Library.h>

#include "pins.h"

using Touch = Arduino_IIC_Touch;

static std::unique_ptr<Arduino_IIC> chip;
static bool ready = false;

bool touchBegin() {
  auto bus = std::make_shared<Arduino_HWIIC>(PIN_SDA, PIN_SCL, &Wire);
  chip.reset(new Arduino_FT3x68(bus, FT3168_DEVICE_ADDRESS, PIN_TOUCH_RESET, DRIVEBUS_DEFAULT_VALUE));
  // Each try resets the chip, which now and then isn't ready in time.
  ready = false;
  for (int i = 0; i < 3 && !ready; i++) ready = chip->begin();
  if (ready) chip->IIC_Write_Device_State(Touch::Device::TOUCH_POWER_MODE, Touch::Device_Mode::TOUCH_POWER_ACTIVE);
  return ready;
}

bool touchRead(int& x, int& y) {
  if (!ready) return false;
  const int fingers = static_cast<int>(chip->IIC_Read_Device_Value(Touch::Value_Information::TOUCH_FINGER_NUMBER));
  // A failed read gives -1 or 255.
  if (fingers < 1 || fingers > 5) return false;
  const int readX = static_cast<int>(chip->IIC_Read_Device_Value(Touch::Value_Information::TOUCH_COORDINATE_X));
  const int readY = static_cast<int>(chip->IIC_Read_Device_Value(Touch::Value_Information::TOUCH_COORDINATE_Y));
  if (readX < 0 || readX >= SCREEN_W || readY < 0 || readY >= SCREEN_H) return false;
  x = readX;
  y = readY;
  return true;
}

void touchSetAwake(bool awake) {
  if (awake) {
    if (chip) touchBegin();  // only a reset wakes it
  } else if (ready) {
    chip->IIC_Write_Device_State(Touch::Device::TOUCH_POWER_MODE, Touch::Device_Mode::TOUCH_POWER_HIBERNATE);
    ready = false;
  }
}
