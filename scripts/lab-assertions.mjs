export const checks = {
  orbit: async (page) => {
    await page.getByLabel('公转速度').focus({ timeout: 2000 })
    await page.keyboard.press('End')
    await page.getByText('2.0×', { exact: true }).waitFor({ timeout: 2000 })
  },
  notes: async (page) => {
    await page.getByRole('button', { name: '采样' }).click({ timeout: 2000 })
    await page.getByText('采样定理', { exact: true }).waitFor({ timeout: 2000 })
  },
  palette: async (page) => {
    await page.getByLabel('HEX 色值').fill('#34D399', { timeout: 2000 })
    await page.getByRole('button', { name: '转换' }).click({ timeout: 2000 })
    await page.getByText('rgb(52, 211, 153)', { exact: true }).waitFor({ timeout: 2000 })
  },
  lights: async (page) => {
    await page.getByRole('button', { name: '第 1 扇窗' }).click({ timeout: 2000 })
    await page.getByText('已点亮 1 扇窗', { exact: true }).waitFor({ timeout: 2000 })
  },
  aspect: async (page) => {
    await page.getByLabel('宽度（像素）').fill('1200', { timeout: 2000 })
    await page.getByRole('button', { name: '4:3', exact: true }).click({ timeout: 2000 })
    await page.getByText('1200 × 900 px', { exact: true }).waitFor({ timeout: 2000 })
  },
}
