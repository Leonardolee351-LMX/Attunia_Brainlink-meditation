# Grove GSR / CH340 皮电接入

自定制脑电产品目录里的 Arduino 草图实际是 **Grove GSR 皮电**协议，不是 BrainLink ThinkGear（`0xAA 0xAA` / 57600）。Attunia 同时保留两条通路，不要用错波特率。

## 硬件与串口

- 芯片：USB-SERIAL **CH340**（Windows 设备管理器里常见为 `USB-SERIAL CH340 (COMx)`，近期联调口为 **COM10**）
- USB Vendor ID：`0x1A86`（WCH）
- 参数：**9600 8N1**，无流量控制，ASCII 文本
- 无需启动指令。打开串口可能因 DTR 复位 Arduino，请等几秒再判断有没有数据

## 草图输出

`AnalogReadSerial.ino`（A2，10 次平均）：

```
Serial.begin(9600);
// ...
Serial.println(gsr_average);  // 每行一个整数
```

演示草图 `Arduino_GSR.ino` 同样 9600，可能打印：

```
threshold =123
sensorValue=456
Emotion Changes Detected!
```

解析器只把「纯整数行」和 `sensorValue=…` 当作一次皮肤采样；`threshold` 是演示草图的阈值，事件行忽略。

## 电阻 / 电导

原文：「R = ((1024+2得到的数值)10000)/(512-得到的数值)，电导率为1/R，单位是西门子」

按 Seeed Grove GSR 补全为：

```
R = ((1024 + 2 * value) * 10000) / (512 - value)   // 欧姆
G = 1 / R                                          // 西门子
```

`value == 512` 会除零；`value > 512` 得到负电阻。这两种以及超出 0..1023 的值都不会计算 R/G。

## 在设备页连接

1. 用 Chrome 或 Edge（需要 Web Serial）
2. 把 CH340 板插上 USB，确认设备管理器里的 COM 口，并关掉 Arduino 串口监视器（口不能被占用）
3. 打开 Attunia 开屏流程里的 **设备页**
   - 若本机串口桥在跑且扫描到 CH340：点 **连接 Grove GSR · COMx**
   - 否则点 **其他连接方式** → **皮电 GSR 串口**，在系统弹窗里选 CH340 / COM10
4. 板子刚打开时可能先静默几秒。若一直没有数据，检查是否已烧录上述草图、是否供电、COM 口是否被占用
5. 设备页会显示 **原始 ADC、电阻、电导**。训练页若出现平静/唤醒，会标明来源是 **GSR 皮电**，不是头环 attention / meditation

BrainLink Lite 仍走 **57600 + ThinkGear**（本机桥或「Chrome 串口头环」/ BLE）。不要把 CH340 口按 57600 打开。

串口桥脚本：`collector/serial_bridge.py`（`POST /api/open` 可传 `baud` 与 `protocol`: `gsr` | `thinkgear` | `auto`）。
