#
# Router Home: a simple, phone-friendly web interface for OpenWrt.
# Served at http://<router>/home next to LuCI.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=home-ui
PKG_VERSION:=3.3.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_MAINTAINER:=Router Home contributors

include $(INCLUDE_DIR)/package.mk

define Package/home-ui
  SECTION:=admin
  CATEGORY:=Administration
  TITLE:=Router Home - simple web interface at /home
  DEPENDS:=+rpcd +rpcd-mod-file +rpcd-mod-iwinfo +rpcd-mod-luci +rpcd-mod-ucode \
	+uhttpd +uhttpd-mod-ubus +cgi-io +jsonfilter +luci-base +usign
  PKGARCH:=all
endef

define Package/home-ui/description
  A simple web interface for everyday tasks: internet status, devices
  (pause, rename, fixed address), WiFi, mobile modem and eSIM profiles,
  DNS, WireGuard and Tailscale, front light, firmware updates and backups.
  LuCI stays available for advanced settings.
endef

define Package/home-ui/conffiles
/etc/config/home-ui
/etc/config/fan
/etc/config/home-ui-light
/etc/config/home-ui-guard
/etc/config/home-ui-iot
endef

define Build/Prepare
endef

# the add-on catalog is packed from addons/ (it isn't kept packed in the source)
define Build/Compile
	sh $(CURDIR)/addons/pack.sh $(PKG_BUILD_DIR)/catalog
endef

define Package/home-ui/install
	$(CP) ./files/* $(1)/
	$(INSTALL_DIR) $(1)/usr/share/home-ui/addons
	$(INSTALL_DIR) $(1)/usr/share/home-ui/catalog
	$(CP) $(PKG_BUILD_DIR)/catalog/*.tar.gz $(1)/usr/share/home-ui/catalog/
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/home-ui $(1)/usr/libexec/rpcd/home-ui
	$(INSTALL_DIR) $(1)/usr/libexec/home-ui
	$(INSTALL_BIN) ./files/usr/libexec/home-ui/* $(1)/usr/libexec/home-ui/
	$(INSTALL_BIN) ./files/etc/init.d/home-ui-iot $(1)/etc/init.d/home-ui-iot
	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./files/etc/uci-defaults/90-home-ui $(1)/etc/uci-defaults/90-home-ui
	$(INSTALL_DIR) $(1)/etc/hotplug.d/iface
	$(INSTALL_DATA) ./files/etc/hotplug.d/iface/30-home-ui-sta160 $(1)/etc/hotplug.d/iface/30-home-ui-sta160
	$(INSTALL_DATA) ./files/etc/hotplug.d/iface/40-home-ui-alerts $(1)/etc/hotplug.d/iface/40-home-ui-alerts
	$(INSTALL_BIN) ./files/usr/sbin/home-ui-light $(1)/usr/sbin/home-ui-light
	$(INSTALL_BIN) ./files/etc/init.d/home-ui-light $(1)/etc/init.d/home-ui-light
	$(INSTALL_BIN) ./files/usr/sbin/home-ui-fan $(1)/usr/sbin/home-ui-fan
	$(INSTALL_BIN) ./files/usr/sbin/home-ui-fan-gpio $(1)/usr/sbin/home-ui-fan-gpio
	$(INSTALL_BIN) ./files/etc/init.d/home-ui-fan $(1)/etc/init.d/home-ui-fan
	$(INSTALL_BIN) ./files/etc/init.d/home-ui-guard $(1)/etc/init.d/home-ui-guard
endef

define Package/home-ui/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	/etc/init.d/home-ui-fan enable
	/etc/init.d/home-ui-guard enable; /etc/init.d/home-ui-guard start
	/usr/libexec/home-ui/addon autoinstall
	rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
	/etc/init.d/rpcd restart
}
exit 0
endef

$(eval $(call BuildPackage,home-ui))
